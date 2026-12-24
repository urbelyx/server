// Опасности аварии по журналу: что назвали и что из этого человек уже закончил. Отдельной таблицы нет.
import { journalOf } from '../../../db/journal-of.ts';
import type { Queryable } from '../../../db/pool.ts';
import { EMERGENCY, type HazardKind } from '../../hazard/index.ts';

const { RESOLVED } = EMERGENCY;

/** «requests» — много обращений по дому без признака опасности в тексте. */
export type DangerKind = HazardKind | 'requests';

/** Опасности для людей: в другой заявке это может быть другой человек. */
export const ABOUT_PEOPLE: HazardKind[] = ['trapped', 'medical', 'lift_trapped', 'reported'];

/** Незаконченные опасности задачи x: последнее упоминание позже последнего решения человека (dangersEnded). */
export const DANGERS = (x: string) => `(select k.kind, max(j.created_at) filter (where not j.details ? 'dangersEnded') as at
  from ${journalOf('task', `${x}.id`)} j cross join lateral jsonb_array_elements_text(case when j.details ? 'dangersEnded' then j.details->'dangersEnded'
    when j.details ? 'dangers' then j.details->'dangers' when j.details ? 'hazard' then jsonb_build_array(j.details->'hazard')
    else '["requests"]'::jsonb end) k(kind)
  where j.details ?| array['dangersEnded', 'dangers', 'hazard'] or j.action = 'tasks.possible_emergency'
  group by k.kind having max(j.created_at) filter (where not j.details ? 'dangersEnded')
    > coalesce(max(j.created_at) filter (where j.details ? 'dangersEnded'), '-infinity'))`;

const SUBJECT = (x: string) => `coalesce(${x}.emergency_group, ${x}.id)`;
const OPEN = (x: string) => `${x}.status in ('new', 'assigned', 'in_progress')`;

/**
 * Заявки аварий одним проходом — начало запроса, где есть DANGERS_JSON или LISTED. Без него список сигналов
 * перечитывал бы все заявки организации заново на каждую аварию. subjects — какие аварии.
 */
export const EMERGENCY_TASKS = (subjects: string) => `emergency_tasks as materialized (
  select t.id, t.status, ${SUBJECT('t')} as subject from core.tasks t where ${SUBJECT('t')} in (${subjects}))`;

/** О какой-нибудь заявке аварии опасность не называли ни разу: тогда «много обращений» — отдельная причина. */
const PLAIN = (subject: string) => `exists (select 1 from emergency_tasks f where f.subject = ${subject} and f.status <> 'cancelled'
  and not exists (select 1 from ${journalOf('task', 'f.id')} e where e.details ?| array['dangers', 'hazard']))`;

/** Опасности аварии для карточки сигнала. Время до миллисекунд — столько видно в ответе. */
const LISTED = (subject: string) => `select d.kind, date_trunc('milliseconds', max(d.at)) as at
  from emergency_tasks y cross join lateral ${DANGERS('y')} d
  where y.subject = ${subject} and case when d.kind = 'requests' then ${PLAIN(subject)} else y.status <> 'cancelled' end
  group by d.kind`;

export const DANGERS_JSON = (subject: string) => `coalesce((select json_agg(json_build_object('kind', l.kind, 'at', l.at)) from (${LISTED(subject)}) l), '[]'::json)`;

export async function listedDangers(db: Queryable, subject: string): Promise<{ kind: DangerKind; at: Date }[]> {
  const { rows } = await db.query<{ kind: DangerKind; at: Date }>(`with ${EMERGENCY_TASKS('$1::uuid')} ${LISTED('$1::uuid')}`, [subject]);
  return rows;
}

/** Незаконченные опасности каждой заявки аварии. */
export async function dangersByTask(db: Queryable, taskIds: string[]): Promise<Map<string, DangerKind[]>> {
  const { rows } = await db.query<{ id: string; kinds: DangerKind[] }>(
    `select y.id, array(select d.kind from ${DANGERS('y')} d) as kinds from core.tasks y where y.id = any($1::uuid[])`, [taskIds]);
  return new Map(rows.map((r) => [r.id, r.kinds]));
}

/** Все опасности, которые по задаче когда-либо называли: «снова пахнет» понятно только тому, кто знает, что пахло газом. */
export async function everNamed(db: Queryable, taskId: string): Promise<HazardKind[]> {
  const { rows } = await db.query<{ kind: HazardKind }>(
    `select distinct k.kind from audit.journal j cross join lateral jsonb_array_elements_text(
       case when j.details ? 'dangers' then j.details->'dangers' else jsonb_build_array(j.details->'hazard') end) k(kind)
     where j.object_type = 'task' and j.object_id = $1 and j.details ?| array['dangers', 'hazard']`, [taskId]);
  return rows.map((r) => r.kind);
}

export interface DangerState {
  /** Аварию этой задачи человек уже отметил устранённой. */
  resolved: boolean;
  /** Сигнал о ней кто-то принял или подтвердил. */
  heard: boolean;
  /** О чём принявший уже знает: незаконченные опасности самой задачи, пока работа по ней не сдана. */
  own: DangerKind[];
  /** То же по открытым соседям в группе. */
  near: DangerKind[];
}

export async function dangerState(db: Queryable, taskId: string): Promise<DangerState> {
  const { rows } = await db.query<DangerState>(
    `select ${RESOLVED()} as resolved, exists (select 1 from core.signals s where s.kind = 'emergency' and s.ended_at is null
         and (s.accepted_by is not null or s.confirmed_at is not null) and s.subject_id = ${SUBJECT('t')}) as heard,
       array(select d.kind from ${DANGERS('t')} d where t.status <> 'done') as own,
       array(select distinct d.kind from core.tasks y cross join lateral ${DANGERS('y')} d
         where y.emergency_group = t.emergency_group and y.id <> t.id and ${OPEN('y')}) as near
     from core.tasks t where t.id = $1`, [taskId]);
  return rows[0]!;
}

/** Есть ли в аварии этой задачи другие незакрытые заявки. */
export async function hasNeighbours(db: Queryable, taskId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from core.tasks n join core.tasks y on y.emergency_group = n.emergency_group and y.id <> n.id
     where n.id = $1 and not y.quiet and y.status not in ('closed', 'cancelled') limit 1`, [taskId]);
  return (rowCount ?? 0) > 0;
}

/** Отметить опасность на задаче; split — вывести задачу в свою группу, чтобы о ней сообщил новый сигнал. */
export async function markDanger(db: Queryable, taskId: string, hazard: HazardKind, split: boolean, bump: boolean): Promise<void> {
  await db.query(
    `update core.tasks set hazard = $2, emergency_group = case when $3 then gen_random_uuid() else emergency_group end,
       version = version + case when $4 then 1 else 0 end, updated_at = now() where id = $1`, [taskId, hazard, split, bump]);
}

/** Опасности задачи закончились не все: пометка — по самой опасной из оставшихся. */
export async function setHazard(db: Queryable, taskId: string, hazard: HazardKind | null, leave: boolean): Promise<void> {
  await db.query(
    `update core.tasks set hazard = $2, emergency_group = case when $3 then null else emergency_group end, updated_at = now() where id = $1`,
    [taskId, hazard, leave]);
}

/**
 * Одна отмена на аварию за раз: две последние заявки, отменяемые одновременно, иначе каждая понадеялась бы на другую.
 * Вызывать, уже заняв строку своей задачи.
 */
export async function lockSubject(db: Queryable, taskId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('emergency-end:' || ${SUBJECT('t')}::text, 0)) from core.tasks t where t.id = $1`, [taskId]);
}

/** Всё, о чём говорит эта заявка, есть и в других открытых заявках той же аварии — без неё ничего не потеряется. */
export async function carriedByOthers(db: Queryable, taskId: string): Promise<boolean> {
  const { rows } = await db.query<{ ok: boolean }>(
    `select exists (select 1 from core.tasks y where y.emergency_group = t.emergency_group and y.id <> t.id and ${OPEN('y')})
       and not exists (select 1 from ${DANGERS('t')} d where d.kind <> 'requests' and not exists (
         select 1 from core.tasks y cross join lateral ${DANGERS('y')} n
         where y.emergency_group = t.emergency_group and y.id <> t.id and ${OPEN('y')} and n.kind = d.kind)) as ok
     from core.tasks t where t.id = $1`, [taskId]);
  return rows[0]?.ok ?? false;
}
