// Объединить и разделить: обращения не переносятся, а повторяются у другой опасности. Прежняя запись остаётся со своими — это история.
import type { Queryable } from '../../../db/pool.ts';
import { endDangers, type News } from './dangers.ts';
import { HELD } from './sql.ts';

const PLACE_COLS = 'entrance, floor, premise, spot';

/** Обращения опасности from дальше ведёт into; она наследует то, что ещё не сообщено, и самое раннее обнаружение. by = null — само ядро. */
export async function mergeInto(db: Queryable, from: string, into: string, by: string | null, basis: string): Promise<void> {
  await db.query(
    `insert into core.danger_reports (org_id, danger_id, task_id, source, ${PLACE_COLS}, first_at, last_at)
     select org_id, $2, task_id, source, ${PLACE_COLS}, first_at, last_at from core.danger_reports where danger_id = $1 and left_at is null`, [from, into]);
  await db.query(
    `update core.dangers b set found_at = least(b.found_at, a.found_at), last_at = greatest(b.last_at, a.last_at), alert_at = greatest(b.alert_at, a.alert_at),
       untold = case when 'alert' in (a.untold, b.untold) then 'alert' else coalesce(b.untold, a.untold) end, repeat_at = least(b.repeat_at, a.repeat_at)
     from core.dangers a where a.id = $1 and b.id = $2`, [from, into]);
  await endDangers(db, [from], { how: 'merged', by, basis, into });
}

/** Эти обращения — о другой, самостоятельной опасности. Возвращает её номер; null — таких обращений у этой опасности нет. */
export async function separate(db: Queryable, dangerId: string, reportIds: string[], news: News | null, basis: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `with gone as (update core.danger_reports set left_at = greatest(last_at, clock_timestamp()), left_basis = $4
       where danger_id = $1 and id = any($2::uuid[]) and left_at is null returning *),
     d as (insert into core.dangers (org_id, kind, found_at, last_at, alert_at, untold)
       select o.org_id, o.kind, g.first, clock_timestamp(), case when $3::text = 'alert' then clock_timestamp() else o.alert_at end, $3
       from core.dangers o, (select min(first_at) as first, count(*) as n from gone) g where o.id = $1 and g.n > 0 returning id, org_id),
     r as (insert into core.danger_reports (org_id, danger_id, task_id, source, ${PLACE_COLS}, first_at, last_at)
       select d.org_id, d.id, g.task_id, g.source, g.entrance, g.floor, g.premise, g.spot, g.first_at, g.last_at from d, gone g)
     select id from d`, [dangerId, reportIds, news, basis.trim().slice(0, 1000)]);
  return rows[0]?.id ?? null;
}

/** Опасности, о которых говорит и эта заявка, и другие; с номерами её обращений. «Много обращений» не в счёт: оно и есть общее. */
export async function sharedOf(db: Queryable, taskId: string): Promise<{ id: string; reportIds: string[] }[]> {
  const { rows } = await db.query<{ id: string; reportIds: string[] }>(
    `select h.id, array_agg(h.report_id) as "reportIds" from ${HELD} h where h.task_id = $1 and h.kind <> 'requests'
       and exists (select 1 from core.danger_reports o where o.danger_id = h.id and o.left_at is null and o.task_id <> $1)
     group by h.id order by h.id`, [taskId]);
  return rows;
}

/** Слова заявки from об этих опасностях продолжает заявка to. */
export async function passReports(db: Queryable, from: string, to: string, dangerIds: string[]): Promise<void> {
  await db.query(
    `insert into core.danger_reports (org_id, danger_id, task_id, source, ${PLACE_COLS}, first_at, last_at)
     select org_id, danger_id, $2, source, ${PLACE_COLS}, first_at, last_at from core.danger_reports
     where task_id = $1 and danger_id = any($3::uuid[]) and left_at is null`, [from, to, dangerIds]);
}

export interface Orphan {
  /** Отменённая заявка, которая говорила об опасности последней. */
  taskId: string;
  dangerIds: string[];
}

/** Из этих опасностей — те, что больше никто не ведёт: остались только слова отменённых заявок дома houseId. */
export async function orphansAt(db: Queryable, dangerIds: string[], houseId: string): Promise<Orphan[]> {
  if (!dangerIds.length) return [];
  const { rows } = await db.query<Orphan>(
    `select last.task_id as "taskId", array_agg(last.danger_id order by last.danger_id) as "dangerIds" from (
       select distinct on (d.id) d.id as danger_id, y.id as task_id
       from core.dangers d join core.danger_reports r on r.danger_id = d.id and r.left_at is null join core.tasks y on y.id = r.task_id
       where d.id = any($1::uuid[]) and d.ended_at is null and y.house_id = $2 and y.status = 'cancelled' and not y.quiet and not exists (
         select 1 from core.danger_reports o join core.tasks z on z.id = o.task_id
         where o.danger_id = d.id and o.left_at is null and z.status not in ('closed', 'cancelled') and not z.quiet)
       order by d.id, y.closed_at desc, y.id) last
     group by last.task_id order by last.task_id`, [dangerIds, houseId]);
  return rows;
}
