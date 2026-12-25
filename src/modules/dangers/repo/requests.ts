// «Много обращений по дому» — одна общая опасность аварии: заявки, в словах которых признака опасности нет.
import type { Queryable } from '../../../db/pool.ts';
import { EMERGENCY } from '../../hazard/index.ts';
import { HELD } from './sql.ts';

/** Незаконченные записи «много обращений» этой аварии, от самой давней. */
export async function requestsOf(db: Queryable, group: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select h.id from ${HELD} h join core.tasks t on t.id = h.task_id where h.kind = 'requests' and coalesce(t.emergency_group, t.id) = $1
     group by h.id, h.found_at order by h.found_at, h.id`, [group]);
  return rows.map((r) => r.id);
}

/**
 * Кого из этих заявок считать: в работе, опасности в них не называли ни разу. Заявка, про которую человек уже решил «это не авария»
 * или «устранена», второй раз её не держит.
 */
export async function plainOf(db: Queryable, taskIds: string[]): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select t.id from core.tasks t where t.id = any($1::uuid[]) and ${EMERGENCY.LIVE} and t.hazard is null and not exists (
       select 1 from core.danger_reports r join core.dangers d on d.id = r.danger_id
       where r.task_id = t.id and (d.kind <> 'requests' or d.ended_by is not null or (r.left_at is null and d.ended_at is null)))
     order by t.received_at, t.id`, [taskIds]);
  return rows.map((r) => r.id);
}

/** Заявка больше не «просто обращение»: в ней назвали опасность или она ушла из группы. Возвращает записи, где обращений не осталось. */
export async function leaveRequests(db: Queryable, taskId: string, basis: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `with gone as (update core.danger_reports r set left_at = greatest(r.last_at, clock_timestamp()), left_basis = $2 from core.dangers d
       where d.id = r.danger_id and d.kind = 'requests' and d.ended_at is null and r.task_id = $1 and r.left_at is null returning r.danger_id, r.id)
     select distinct g.danger_id as id from gone g where not exists (
       select 1 from core.danger_reports o where o.danger_id = g.danger_id and o.left_at is null and o.id not in (select id from gone))`, [taskId, basis]);
  return rows.map((r) => r.id);
}
