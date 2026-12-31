// Открытые заявки по адресу — для показа рядом с новой: ничего не объединяется и на аварии не влияет.
import type { Queryable } from '../../../db/pool.ts';
import { EMERGENCY_NOW } from '../../dangers/index.ts';
import { BRIEF_DETAIL } from './brief.ts';
import { IS_PART } from './links.ts';

export interface TaskAtHouse {
  id: string;
  number: number;
  title: string;
  /** Название работы из справочника: без введённого текста, его можно показать другой службе. */
  briefTitle: string;
  briefDetail: string | null;
  premise: string | null;
  entrance: string | null;
  serviceId: string;
  serviceName: string;
  status: string;
  assigneeId: string | null;
  assigneeName: string | null;
  startedAt: Date | null;
  receivedAt: Date;
  emergency: boolean;
  emergencyConfirmed: boolean;
}

const OPEN = `t.status in ('new', 'assigned', 'in_progress', 'done') and not t.quiet`;
const DANGER = EMERGENCY_NOW();

/** Аварии первыми, дальше новые сверху. services: null — всех служб, иначе только этих и назначенные самому человеку. */
export async function openTasksAt(
  db: Queryable, houseIds: string[], only: { services: string[]; personId: string } | null, limit: number,
): Promise<{ total: number; rows: TaskAtHouse[] }> {
  const { rows } = await db.query<TaskAtHouse & { total: number }>(
    `with found as materialized (select t.* from core.tasks t where t.house_id = any($1::uuid[]) and ${OPEN}
       and ($2::uuid[] is null or t.service_id = any($2) or t.assignee_id = $3))
     select (select count(*)::int from found) as total, t.id, t.number::int as number, t.title,
       coalesce(w.title, 'Вид работ уточняется') as "briefTitle", ${BRIEF_DETAIL} as "briefDetail",
       nullif(btrim(t.address->>'premise'), '') as premise, nullif(btrim(t.address->>'entrance'), '') as entrance,
       t.service_id as "serviceId", s.title as "serviceName", t.status, t.assignee_id as "assigneeId", p.name as "assigneeName",
       case when t.status in ('in_progress', 'done') then t.started_at end as "startedAt", t.received_at as "receivedAt",
       x.now as emergency, x.now and exists (select 1 from core.signals g where g.kind = 'emergency' and g.ended_at is null
         and g.confirmed_at is not null and g.subject_id = coalesce(t.emergency_group, t.id)) as "emergencyConfirmed"
     from found t join core.services s on s.id = t.service_id left join core.work_types w on w.id = t.work_type_id
       left join core.people p on p.id = t.assignee_id
       cross join lateral (select ${DANGER} as now) x
     order by emergency desc, t.received_at desc, t.id limit $4`,
    [houseIds, only?.services ?? null, only?.personId ?? null, limit]);
  return { total: rows[0]?.total ?? 0, rows };
}

/** «кв. 12», «12» и «Кв 12» — одна квартира. */
const PREMISE = `nullif(regexp_replace(regexp_replace(lower(t.address->>'premise'), '[^0-9a-zа-яё/]+', '', 'g'), '^(квартира|кв)', ''), '')`;

/** Обращения за сегодня по часам организации, вместе с закрытыми. Обращения и квартиры — разные числа: из одной квартиры могли позвонить трижды. */
export async function todayAt(db: Queryable, houseIds: string[], timeZone: string): Promise<{ requests: number; premises: number }> {
  const { rows } = await db.query<{ requests: number; premises: number }>(
    `select coalesce(sum(t.reports), 0)::int as requests, count(distinct ${PREMISE})::int as premises from core.tasks t
     where t.house_id = any($1::uuid[]) and not t.quiet and t.status <> 'cancelled' and not ${IS_PART('t')}
       and t.received_at >= date_trunc('day', now() at time zone $2) at time zone $2`, [houseIds, timeZone]);
  return rows[0]!;
}
