// «Возможная авария»: много обращений по одному дому за короткое время.
import type { Queryable } from '../../../db/pool.ts';
import { HELD, IN_DANGER, UNDER_ALARM } from '../../dangers/index.ts';
import { EMERGENCY } from '../../hazard/index.ts';
import { IS_PART } from './links.ts';

const { LIVE, RESOLVED } = EMERGENCY;

export interface HouseRequest {
  id: string;
  /** null и тогда, когда прежняя авария позади: устранена или вся работа по ней сдана. Новые обращения — новая авария. */
  group: string | null;
  /** Предмет её аварийного сигнала — группа или сама заявка; null в тех же случаях. */
  subject: string | null;
  reports: number;
  open: boolean;
  /** Входит в аварию, которую уже подтвердил человек. */
  confirmed: boolean;
  /** Сигнал о ней кто-то принял: он знает только то, что в сигнале названо. */
  heard: boolean;
  /** В словах названа опасность. */
  named: boolean;
  /** Входит в общий счёт «много обращений по дому». */
  counted: boolean;
}

const OPEN = (x: string) => `${x}.status in ('new', 'assigned', 'in_progress')`;

/** Идёт сигнал об аварии задачи x, который человек подтвердил или хотя бы принял (confirmed_at, accepted_by). */
const SIGNAL = (x: string, how: string) => `exists (select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null
  and s.${how} is not null and s.subject_id = coalesce(${x}.emergency_group, ${x}.id))`;

/** Работа по аварии задачи x ещё идёт. */
const UNDER_WAY = (x: string) => `exists (select 1 from core.tasks w
  where coalesce(w.emergency_group, w.id) = coalesce(${x}.emergency_group, ${x}.id) and ${OPEN('w')})`;

const CONFIRMED = (x: string) => `(${SIGNAL(x, 'confirmed_at')} and ${UNDER_WAY(x)})`;

/** Авария задачи x позади: её устранили, или ею занимались и вся работа сдана. Новое обращение после этого значит, что беда вернулась. */
const OVER = (x: string) => `(${RESOLVED(x)} or ((${SIGNAL(x, 'confirmed_at')} or ${SIGNAL(x, 'accepted_by')}) and not ${UNDER_WAY(x)}))`;

/** Обращение людей: не работа, которую организация выдала сама (отключение и подключение электроэнергии), и не вторая заявка того же обращения. */
const IS_REQUEST = `not exists (select 1 from core.task_field_work f where f.task_id = t.id) and not ${IS_PART('t')}`;

/**
 * Обращения (задачи) по дому в окне времени вокруг момента, кроме отменённых и тихих — под блокировкой строк.
 * Блокировка нужна, чтобы считать по свежему состоянию: если переразбор в другой транзакции как раз делает
 * эти задачи тихими, запрос дождётся его и перепроверит условие. Порядок блокировки — как у переразбора.
 */
export async function houseRequests(
  db: Queryable,
  houseId: string,
  from: string,
  to: string,
): Promise<HouseRequest[]> {
  const { rows } = await db.query<HouseRequest>(
    `select t.id, case when not x.over then t.emergency_group end as "group", case when not x.over then coalesce(t.emergency_group, t.id) end as subject,
       t.reports, ${OPEN('t')} as open, ${CONFIRMED('t')} as confirmed, not x.over and ${SIGNAL('t', 'accepted_by')} as heard,
       t.hazard is not null as named, exists (select 1 from ${HELD} h where h.task_id = t.id and h.kind = 'requests') as counted
     from core.tasks t cross join lateral (select ${OVER('t')} as over) x
     where t.house_id = $1::uuid and t.received_at between $2 and $3 and t.status <> 'cancelled' and not t.quiet and t.outage_link is null and ${IS_REQUEST}
     order by t.received_at, t.id for no key update of t`,
    [houseId, from, to],
  );
  return rows;
}

/**
 * Одна проверка «возможной аварии» на дом за раз: два одновременных новых обращения по дому
 * иначе не видят друг друга (каждое ещё не записано) и оба насчитывают меньше порога.
 */
export async function lockHouse(db: Queryable, houseId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('emergency:' || $1, 0))`, [houseId]);
}

export interface HouseSignal {
  subject: string;
  accepted: boolean;
  confirmed: boolean;
}

/**
 * Занять живые сигналы об авариях этого дома: пока решаем, присоединить ли к ним обращение, человек их не закончит.
 * Задача уже в группе ничего не присоединяет — тогда и занимать нечего. Порядок «сигнал, потом задачи» — как у решения человека.
 */
export async function holdHouseSignals(db: Queryable, taskId: string, houseId: string): Promise<HouseSignal[]> {
  const { rows } = await db.query<HouseSignal>(
    `select s.subject_id as subject, s.accepted_by is not null as accepted, s.confirmed_at is not null as confirmed
     from core.signals s where s.kind = 'emergency' and s.ended_at is null
       and exists (select 1 from core.tasks n where n.id = $1 and n.emergency_group is null)
       and exists (select 1 from core.tasks x where x.house_id = $2 and x.id <> $1 and coalesce(x.emergency_group, x.id) = s.subject_id)
     order by s.id for update of s`, [taskId, houseId]);
  return rows;
}

/**
 * Обращение вошло в уже известную аварию: subject — её группа или заявка, с которой она началась. false — у обращения своя авария
 * или своя группа, и его не трогаем: своего сигнала оно уже дождалось.
 */
export async function joinSubject(db: Queryable, taskId: string, subject: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `with first as (update core.tasks set emergency_group = id where id = $2 and emergency_group is null)
     update core.tasks t set emergency_group = $2, updated_at = now() where t.id = $1 and t.emergency_group is null and not t.quiet
       and not exists (select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null and s.subject_id = t.id)`, [taskId, subject]);
  return (rowCount ?? 0) > 0;
}

/**
 * Присоединить обращение, в котором опасность не названа, к подтверждённой аварии этого дома с тем же видом работ. Работа по ней уже
 * идёт, поэтому новое обращение никого не будит. Сколько прошло времени, не важно: авария идёт, пока в работе хоть одна её задача.
 * Названная опасность за подтверждённой аварией не прячется: «пахнет газом» при аварии отопления — своя авария.
 * Задача уже в группе — чужих строк не занимаем: их сигнал не занят (holdHouseSignals), и встречное решение по нему ждало бы нас, а мы его.
 */
export async function joinConfirmed(db: Queryable, taskId: string, houseId: string): Promise<string | null> {
  const { rows } = await db.query<{ group: string }>(
    `with a as (
       select coalesce(x.emergency_group, x.id) as id from core.tasks x join core.tasks n on n.id = $1
       where x.house_id = $2 and x.id <> $1 and n.emergency_group is null and not n.quiet and n.hazard is null
         and x.work_type_id = n.work_type_id and ${CONFIRMED('x')} order by x.received_at limit 1),
     first as (update core.tasks set emergency_group = a.id from a where core.tasks.id = a.id and emergency_group is null)
     update core.tasks t set emergency_group = a.id, updated_at = now() from a
     where t.id = $1 and t.emergency_group is null and not t.quiet returning a.id as "group"`, [taskId, houseId]);
  return rows[0]?.group ?? null;
}

/**
 * Пометить задачи одной группой; открытые поднять не ниже начальника службы (уровень 2). Уже помеченные не трогаем:
 * иначе каждый новый звонок из пачки переписывал бы все заявки дома (и менял бы их версию у тех, кто смотрит карточку).
 */
export async function markEmergency(db: Queryable, ids: string[], group: string | null): Promise<string | null> {
  const { rows } = await db.query<{ group: string }>(
    `with g as (select coalesce($2::uuid, gen_random_uuid()) as id),
     marked as (
       update core.tasks t set emergency_group = g.id,
         escalated_at = case when t.status in ('new', 'assigned', 'in_progress') and t.escalation_level < 2
                             then now() else t.escalated_at end,
         escalation_level = case when t.status in ('new', 'assigned', 'in_progress')
                                 then greatest(t.escalation_level, 2) else t.escalation_level end,
         updated_at = now()
       from g where t.id = any($1::uuid[]) and not t.quiet
         and (t.emergency_group is distinct from g.id or (t.escalation_level < 2 and t.status in ('new', 'assigned', 'in_progress')))
       returning t.id)
     select g.id as "group" from g
     where exists (select 1 from marked) or exists (select 1 from core.tasks t where t.id = any($1::uuid[]) and not t.quiet and t.emergency_group = g.id)`,
    [ids, group],
  );
  // Задачи могли стать тихими после того, как их отобрали (переразбор в другой транзакции).
  return rows[0]?.group ?? null;
}

const ACTIVE = `${LIVE} and (${IN_DANGER()} or ${UNDER_ALARM})`;

/** По задаче идёт авария: опасность не закончена или заявку ведёт действующий сигнал. Пока так, принять работу нельзя. */
export async function emergencyActive(db: Queryable, taskId: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.tasks t where t.id = $1 and ${ACTIVE}`, [taskId]);
  return (rowCount ?? 0) > 0;
}

/** Отложенные заявки, которым ждать больше нечего: настал день day (null — ещё не утро), работа кончена или началась авария. */
export async function overdueWaits(db: Queryable, day: string | null): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select t.id from core.task_waits w join core.tasks t on t.id = w.task_id
     where w.ended_at is null and (w.until <= $1::date or t.status not in ('assigned', 'in_progress') or (${ACTIVE})) order by t.id`, [day]);
  return rows.map((r) => r.id);
}

/** Сколько в группе обращений (задача из домового чата — сразу несколько), которые считаются для «возможной аварии» (не тихие, не отменённые). */
export async function groupSize(db: Queryable, group: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select coalesce(sum(reports), 0)::int as n from core.tasks where emergency_group = $1 and not quiet and status <> 'cancelled' and not ${IS_PART('core.tasks')}`, [group]);
  return rows[0]!.n;
}

/** Аварию этой группы подтвердил человек. Сигнал занят до конца транзакции: пока решаем, его не подтвердят и не закончат. */
export async function holdConfirmed(db: Queryable, group: string): Promise<boolean> {
  const { rows } = await db.query<{ confirmed: boolean }>(
    `select confirmed_at is not null as confirmed from core.signals where kind = 'emergency' and subject_id = $1 and ended_at is null for update`, [group]);
  return rows[0]?.confirmed ?? false;
}

/**
 * Обращений для «возможной аварии» больше не хватает: заявки выходят из группы, кроме тех, где названа опасность, — если такая одна,
 * группа не нужна и ей. Возвращает заявки с опасностью: у них авария продолжается. Уровень подъёма пересчитает фоновая проверка.
 */
export async function dissolveGroup(db: Queryable, group: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `with held as materialized (select t.id, t.received_at from core.tasks t where t.emergency_group = $1 and ${LIVE} and ${IN_DANGER()}),
     gone as (update core.tasks set emergency_group = null, updated_at = now()
       where emergency_group = $1 and (id not in (select id from held) or (select count(*) from held) = 1))
     select id from held order by received_at, id`, [group]);
  return rows.map((r) => r.id);
}

/** Жителей стало больше: поднять число обращений открытой задачи (никогда не уменьшается). null — менять нечего. */
export async function raiseReports(
  db: Queryable, taskId: string, reports: number,
): Promise<{ houseId: string; receivedAt: string; group: string | null } | null> {
  const { rows } = await db.query<{ houseId: string; receivedAt: string; group: string | null }>(
    `update core.tasks set reports = $2, updated_at = now()
     where id = $1 and reports < $2 and status in ('new', 'assigned', 'in_progress') and house_id is not null
     returning house_id as "houseId", received_at as "receivedAt", case when not ${RESOLVED('core.tasks')} then emergency_group end as "group"`,
    [taskId, reports]);
  return rows[0] ?? null;
}
