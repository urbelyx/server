// Объединить и разделить: какие аварии ведут эти опасности и какие заявки в них входят.
import type { Queryable } from '../../../db/pool.ts';
import { LIVE_HELD, SUBJECT } from '../../dangers/index.ts';

/** Предмет аварии каждой из опасностей. Законченных и тех, о которых не осталось заявок в работе, здесь нет. */
export async function subjectsOf(db: Queryable, dangerIds: string[]): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; subject: string }>(
    `select distinct on (h.id) h.id, ${SUBJECT} as subject from ${LIVE_HELD} where h.id = any($1::uuid[]) order by h.id, ${SUBJECT}`, [dangerIds]);
  return new Map(rows.map((r) => [r.id, r.subject]));
}

/** Службы заявок, которые говорили об этой опасности, — и законченной тоже: по ним видно, чужая ли она сотруднику. */
export async function servicesOfDanger(db: Queryable, dangerId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select distinct t.service_id as id from core.danger_reports r join core.tasks t on t.id = r.task_id where r.danger_id = $1`, [dangerId]);
  return rows.map((r) => r.id);
}

/** Все заявки аварии from дальше — в аварии to: её группе или заявке, с которой она началась. */
export async function moveTasks(db: Queryable, from: string, to: string): Promise<void> {
  await db.query(
    `with first as (update core.tasks set emergency_group = id where id = $2 and emergency_group is null)
     update core.tasks t set emergency_group = $2, updated_at = now() where ${SUBJECT} = $1`, [from, to]);
}

/** Эти заявки — отдельная авария group. */
export async function regroup(db: Queryable, taskIds: string[], group: string): Promise<void> {
  await db.query(`update core.tasks set emergency_group = $2, updated_at = now() where id = any($1::uuid[])`, [taskIds, group]);
}

/** Часть заявок ушла: в сигнале — сколько обращений осталось. */
export async function recount(db: Queryable, subject: string): Promise<void> {
  await db.query(
    `update core.signals s set reports = greatest(1, (select coalesce(sum(t.reports), 0) from core.tasks t
       where ${SUBJECT} = $1 and not t.quiet and t.status <> 'cancelled')) where s.kind = 'emergency' and s.ended_at is null and s.subject_id = $1`, [subject]);
}
