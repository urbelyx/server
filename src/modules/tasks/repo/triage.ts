import type { Queryable } from '../../../db/pool.ts';

/** Кто разбирает задачу; null — никто. Версию задачи не меняет: чужая открытая карточка не устаревает. */
export async function setTriage(db: Queryable, id: string, personId: string | null): Promise<void> {
  await db.query(`update core.tasks set triage_by = $2, triage_at = case when $2::uuid is null then null else now() end where id = $1`, [id, personId]);
}
