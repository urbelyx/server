import type { Queryable } from '../../../db/pool.ts';

/** Освободить разбор темы: принявший сигнал ушёл или не справился. */
export async function dropTriage(db: Queryable, taskId: string): Promise<void> {
  await db.query(`update core.tasks set triage_by = null, triage_at = null where id = $1 and triage_by is not null`, [taskId]);
}

/** Задачи аварии и их службы. */
export async function groupTasks(db: Queryable, subjectId: string): Promise<{ id: string; serviceId: string }[]> {
  const { rows } = await db.query<{ id: string; serviceId: string }>(
    `select id, service_id as "serviceId" from core.tasks where coalesce(emergency_group, id) = $1 order by received_at, id for update`, [subjectId]);
  return rows;
}

/** Когда по задачам аварии в последний раз назвали опасность (до миллисекунд — столько видно в ответе). */
export const DANGER_AT = (subject: string) => `(select date_trunc('milliseconds', max(j.created_at)) from core.tasks y
  join audit.journal j on j.object_type = 'task' and j.object_id = y.id::text and j.details ? 'hazard'
  where coalesce(y.emergency_group, y.id) = ${subject})`;

export async function dangerAt(db: Queryable, subjectId: string): Promise<Date | null> {
  const { rows } = await db.query<{ at: Date | null }>(`select ${DANGER_AT('$1::uuid')} as at`, [subjectId]);
  return rows[0]!.at;
}

/** Это не авария: пометки сняты, задачи остаются и идут обычным порядком. Уровень подъёма пересчитает фоновая проверка. */
export async function clearEmergency(db: Queryable, taskIds: string[]): Promise<void> {
  await db.query(`update core.tasks set emergency_group = null, hazard = null, updated_at = now() where id = any($1::uuid[])`, [taskIds]);
}
