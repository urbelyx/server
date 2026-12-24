import type { Queryable } from '../../../db/pool.ts';

/** Отпечаток текста внешней записи, который ядро уже учло; null — запись с тех пор не меняли. */
export async function seenSourceText(db: Queryable, taskId: string): Promise<string | null> {
  const { rows } = await db.query<{ seen: string }>(
    `select details->>'sourceText' as seen from audit.journal
     where object_type = 'task' and object_id = $1 and action = 'tasks.edit' and details ? 'sourceText'
     order by created_at desc, id desc limit 1`, [taskId]);
  return rows[0]?.seen ?? null;
}
