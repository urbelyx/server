import type { Queryable } from '../../../db/pool.ts';

/** Освободить разбор темы: принявший сигнал ушёл или не справился. */
export async function dropTriage(db: Queryable, taskId: string): Promise<void> {
  await db.query(`update core.tasks set triage_by = null, triage_at = null where id = $1 and triage_by is not null`, [taskId]);
}

/** Задачи аварии и их службы. */
export async function groupTasks(db: Queryable, subjectId: string): Promise<{ id: string; serviceId: string }[]> {
  const { rows } = await db.query<{ id: string; serviceId: string }>(
    `select id, service_id as "serviceId" from core.tasks where coalesce(emergency_group, id) = $1 order by received_at, id for no key update`, [subjectId]);
  return rows;
}

/** Это не авария: пометки сняты, задачи остаются и идут обычным порядком. Уровень подъёма пересчитает фоновая проверка. */
export async function clearEmergency(db: Queryable, taskIds: string[]): Promise<void> {
  await db.query(`update core.tasks set emergency_group = null, hazard = null, updated_at = now() where id = any($1::uuid[])`, [taskIds]);
}
