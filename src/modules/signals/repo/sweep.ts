// Причины сигналов — по состоянию задач. Проверка ищет задачи, о которых сигнала ещё нет, и сигналы, причина которых ушла.
// Поэтому сигнал нельзя потерять: не важно, кто и как изменил задачу, и работал ли сервер в эту минуту.
import type { Queryable } from '../../../db/pool.ts';
import { LIVE_HELD, SUBJECT, UNDER_ALARM as CALLED } from '../../dangers/index.ts';
import { EMERGENCY } from '../../hazard/index.ts';

const OPEN = `t.status in ('new', 'assigned', 'in_progress') and not t.quiet`;
const { LIVE, URGENT } = EMERGENCY;
// CALLED: об аварии уже зовёт свой сигнал — обычный о той же задаче не нужен. Своего сигнала нет — задача идёт обычным порядком, а не молчит.

/** Исполнителя отключили, а открытая заявка осталась за ним: сама она никому не перейдёт, назначить другого должен человек. */
const ORPHANED = `(${OPEN} and exists (select 1 from core.people p where p.id = t.assignee_id and not p.active))`;

/**
 * Заявку отложили (core.task_waits, владелец 26.12): «просрочено» и «не взяли» молчат до дня возврата, просрочка в списках и сводке остаётся.
 * Ожидание кончилось — ещё столько, сколько служба даёт взять новую заявку: сначала возвращается исполнитель, не пошло — обычный порядок
 * одним новым сигналом. Опасность и остальные сигналы об ожидании не спрашивают. День давно прошёл, а отметка осталась (сбой) — зовём.
 */
export const onHold = (at: string) => `exists (select 1 from core.task_waits w where w.task_id = t.id and case when w.ended_at is null
    then w.until >= (${at}::timestamptz)::date - 1
    else w.ended_at > ${at}::timestamptz - make_interval(mins => coalesce((select v.not_taken_minutes from core.services v where v.id = t.service_id), 30)) end)`;
const ON_HOLD = onHold('$1');

interface Cause {
  /** Причина держится: пока верно, сигнал живёт. */
  holds: string;
  /** Дополнительно к причине — чтобы открыть. $1 — сейчас. */
  opens: string;
}

export const CAUSES = {
  overdue: { holds: `${OPEN} and t.due_at <= $1 and not ${CALLED} and not ${ON_HOLD}`, opens: `t.due_at >= o.signals_since` },
  not_taken: {
    holds: `${OPEN} and t.escalation_level = 1 and t.status <> 'in_progress' and t.due_at > $1 and not ${CALLED} and not ${ON_HOLD}
      and coalesce(t.attention_reason, '') not in ('unknown_topic', 'no_area', 'foreign_house', 'house_unclear', 'work_conflict', 'outage_check', 'outage_overdue')`,
    opens: `t.escalated_at >= o.signals_since`,
  },
  unclassified: {
    holds: `t.status = 'new' and not t.quiet and t.needs_attention and t.attention_reason in ('unknown_topic', 'no_area', 'foreign_house', 'house_unclear', 'work_conflict') and not ${CALLED}`,
    opens: `t.created_at >= o.signals_since`,
  },
  review: { holds: `t.status = 'done' and not t.quiet`, opens: `t.done_at >= o.signals_since` },
  // «Назначьте исполнителя»: здесь — после отключения работника, когда бы его ни отключили; о неудачном подборе сигнал открывает сам подбор.
  needs_manual: { holds: `((t.status = 'new' and t.assignee_id is null) or ${ORPHANED})`, opens: ORPHANED },
} satisfies Record<string, Cause>;

type TaskKind = keyof typeof CAUSES;

/** Просят передать и сданную работу: ответ на просьбу нужен, пока её не приняли. */
const MOVABLE = `t.status in ('new', 'assigned', 'in_progress', 'done') and not t.quiet`;

/** Открывают другие части ядра; здесь — только закрытие, когда задача сама вышла из этого состояния. */
const OUTSIDE = {
  not_accepted: `t.status = 'new' and t.assignee_id is null`,
  transfer_request: MOVABLE,
  transfer_dispute: MOVABLE,
};

async function openTaskSignals(db: Queryable, kind: TaskKind, at: string): Promise<void> {
  await db.query(
    `insert into core.signals (org_id, kind, subject_id, task_id, service_id, opened_at, next_at)
     select t.org_id, $2, t.id, t.id, t.service_id, $1, $1 from core.tasks t join core.organizations o on o.id = t.org_id
     where ${CAUSES[kind].holds} and ${CAUSES[kind].opens}
       and not exists (select 1 from core.signals s where s.kind = $2 and s.subject_id = t.id and s.ended_at is null)
     on conflict do nothing`, [at, kind]);
}

/** Авария — один сигнал на группу обращений или на одну заявку. Причина — незаконченная опасность: сколько дней заявке, не важно. */
async function openEmergencies(db: Queryable, at: string): Promise<void> {
  await db.query(
    `insert into core.signals (org_id, kind, subject_id, task_id, service_id, reports, opened_at, next_at)
     select x.org_id, 'emergency', x.subject, (array_agg(x.id order by x.received_at, x.id))[1],
       (array_agg(x.service_id order by x.received_at, x.id))[1], sum(x.reports), $1, $1
     from (select distinct t.id, t.org_id, ${SUBJECT} as subject, t.service_id, t.reports, t.received_at from ${LIVE_HELD}) x
     where not exists (select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null and s.subject_id = x.subject)
     group by x.org_id, x.subject
     on conflict do nothing`, [at]);
}

/** Живые сигналы об авариях — сразу все и по порядку номеров, как у нового обращения (holdHouseSignals): иначе один ждёт другого по кругу. */
async function holdEmergencies(db: Queryable): Promise<void> {
  await db.query(`select 1 from core.signals where kind = 'emergency' and ended_at is null order by id for no key update`);
}

async function closeGone(db: Queryable, at: string): Promise<void> {
  const kinds = { ...Object.fromEntries(Object.entries(CAUSES).map(([k, c]) => [k, c.holds])), ...OUTSIDE };
  for (const [kind, holds] of Object.entries(kinds)) {
    await db.query(
      `update core.signals s set ended_at = $1::timestamptz, end_reason = 'cause_gone' from core.tasks t
       where s.kind = $2 and s.ended_at is null and t.id = s.task_id and not coalesce((${holds}), false)`, [at, kind]);
  }
  await db.query(
    `update core.signals s set ended_at = $1::timestamptz, end_reason = 'cause_gone'
     where s.kind = 'emergency' and s.ended_at is null and not exists (select 1 from ${LIVE_HELD} where ${SUBJECT} = s.subject_id)`, [at]);
}

/** Задача перешла в другую службу: прежний ответственный уже ни при чём, порядок начинается заново. */
async function followService(db: Queryable, at: string): Promise<void> {
  await db.query(
    `update core.signals s set service_id = t.service_id, step = -1, next_at = $1::timestamptz, accepted_by = null, accepted_at = null,
       accepted_on_duty = false from core.tasks t
     where s.ended_at is null and t.id = s.task_id and s.service_id <> t.service_id
       and s.kind in ('overdue', 'not_taken', 'review', 'not_accepted', 'needs_manual', 'report_review')`, [at]);
  // Аварийный сигнал не прерывается: меняется только служба. Новой службе о нём сообщает service/moved.ts.
  await db.query(
    `update core.signals s set service_id = t.service_id from core.tasks t
     where s.ended_at is null and t.id = s.task_id and s.service_id <> t.service_id and s.kind = 'emergency'`);
}

/** Число обращений за аварией. Заодно сигнал переходит на открытую задачу, если работа по прежней сдана или закрыта. */
async function followGroups(db: Queryable): Promise<void> {
  await db.query(
    `with g as (
       select ${SUBJECT} as subject, sum(t.reports)::int as reports,
         coalesce(array_agg(t.id order by t.received_at, t.id) filter (where ${OPEN}),
           array_agg(t.id order by t.received_at, t.id) filter (where ${LIVE})) as open
       from core.tasks t where ${URGENT} and not t.quiet and t.status <> 'cancelled'
         and ${SUBJECT} in (select subject_id from core.signals where kind = 'emergency' and ended_at is null)
       group by 1)
     update core.signals s set reports = greatest(s.reports, g.reports), task_id = case when s.task_id = any(g.open) then s.task_id else g.open[1] end
     from g where s.kind = 'emergency' and s.ended_at is null and s.subject_id = g.subject and g.open is not null
       and (g.reports > s.reports or not s.task_id = any(g.open))`);
}

/** Назвали новую опасность, стало хуже или сказали снова: сигнал разбирается сейчас, а не когда подойдёт срок (service/engine.ts). */
async function followNews(db: Queryable): Promise<void> {
  await db.query(
    `update core.signals s set bumped = true where s.kind = 'emergency' and s.ended_at is null and not s.bumped
       and s.subject_id in (select ${SUBJECT} from ${LIVE_HELD} where h.untold is not null)`);
}

/**
 * Всех, кому ушёл сигнал, отключили: следующую ступень не ждать (у приёмки это сутки). Больше четверти часа вперёд —
 * чтобы не торопить сигнал, который сам порядок отложил до утра и перепроверяет.
 */
async function skipDisabled(db: Queryable, at: string): Promise<void> {
  await db.query(
    `update core.signals s set next_at = $1::timestamptz where s.ended_at is null and s.accepted_by is null and s.kind <> 'report_confirm'
       and s.next_at > $1::timestamptz + interval '15 minutes'
       and exists (select 1 from core.signal_recipients r where r.signal_id = s.id and r.round = s.round)
       and not exists (select 1 from core.signal_recipients r join core.people p on p.id = r.person_id and p.active
         where r.signal_id = s.id and r.round = s.round)`, [at]);
}

export async function sweep(db: Queryable, now: Date): Promise<void> {
  const at = now.toISOString();
  await holdEmergencies(db);
  await closeGone(db, at);
  await followService(db, at);
  await followGroups(db);
  await skipDisabled(db, at);
  await openEmergencies(db, at);
  await followNews(db);
  for (const kind of Object.keys(CAUSES) as TaskKind[]) await openTaskSignals(db, kind, at);
}

/** Действия, по которым видно, что делом занимаются, — если их сделал сотрудник, а не бот, агент или само ядро. */
export const PROGRESS = ['tasks.assign', 'tasks.take', 'tasks.start', 'tasks.edit', 'tasks.note', 'tasks.transfer', 'tasks.classify',
  'tasks.outage_repair'];

/** С какого времени работа отвечает на эту опасность: её обнаружили или стало хуже. */
const CALLED_AT = 'greatest(s.opened_at, h.alert_at)';
/** Задачу сдал отчёт с телефона, а сама работа сделана до сигнала. Запись отчёта и сдача — одна операция, время у них одно. */
const DONE_BEFORE = `exists (select 1 from core.task_notes n where n.task_id = t.id and n.report_id is not null
  and n.created_at = t.done_at and n.performed_at <= ${CALLED_AT})`;
/** По опасности h работы идут или все сданы уже после сигнала о ней. */
const HANDLED = `(bool_or(t.status = 'in_progress')
  or (bool_or(t.status = 'done' and t.done_at > ${CALLED_AT} and not ${DONE_BEFORE}) and not bool_or(t.status in ('new', 'assigned'))))`;

/**
 * Сдвинулось ли дело с прошлой проверки: срок и «не взяли» — человек что-то сделал; авария — занимаются каждой её опасностью: по одной
 * работа идёт, а другую могли забыть. Сданное до сигнала о новой опасности ничего не говорит, как и отчёт без сети о работе, сделанной
 * до него: дошёл он позже, а об опасности работник ещё не знал.
 */
export async function isMoving(db: Queryable, s: { kind: string; subjectId: string; taskId: string | null }, since: Date): Promise<boolean> {
  if (s.kind === 'emergency') {
    const { rowCount: standing } = await db.query(
      `select 1 from ${LIVE_HELD} join core.signals s on s.kind = 'emergency' and s.subject_id = $1 and s.ended_at is null
       where ${SUBJECT} = $1 group by h.id having not ${HANDLED}`, [s.subjectId]);
    return !standing;
  }
  if (s.kind !== 'overdue' && s.kind !== 'not_taken') return false;
  const { rowCount } = await db.query(
    `select 1 from audit.journal j join core.people p on p.id = j.actor_id
     where j.object_type = 'task' and j.object_id = $1 and j.action = any($2::text[]) and j.created_at > $3 limit 1`, [s.taskId, PROGRESS, since.toISOString()]);
  return (rowCount ?? 0) > 0;
}

/** Службы всех задач аварии: отвечает каждая. */
export async function servicesOfGroup(db: Queryable, subjectId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select distinct t.service_id as id from core.tasks t where coalesce(t.emergency_group, t.id) = $1 and ${LIVE}`, [subjectId]);
  return rows.map((r) => r.id);
}

export interface TaskFacts {
  assigneeId: string | null;
  urgent: boolean;
}

export async function factsOf(db: Queryable, taskId: string | null): Promise<TaskFacts> {
  const { rows } = await db.query<TaskFacts>(
    `select t.assignee_id as "assigneeId", ${URGENT} as urgent from core.tasks t where t.id = $1`, [taskId]);
  return rows[0] ?? { assigneeId: null, urgent: false };
}
