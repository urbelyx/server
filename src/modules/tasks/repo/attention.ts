// Пометка «сверьте с записью»: внешняя запись, которую программа не приняла (договор, attentionReason).
import type { Queryable } from '../../../db/pool.ts';

const MISMATCH = 'call_mismatch';

/** Заявка уже ждёт человека по другой причине — та остаётся: по ней зовёт свой сигнал, а непринятое видно в ходе заявки. */
export async function markMismatch(db: Queryable, taskId: string): Promise<void> {
  await db.query(`update core.tasks set needs_attention = true, attention_reason = $2, updated_at = now() where id = $1 and not needs_attention`, [taskId, MISMATCH]);
}

/** Запись приняли или заявку поправил сотрудник: сверять больше нечего. Возвращает true, если пометка была. */
export async function clearMismatch(db: Queryable, taskId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.tasks set needs_attention = false, attention_reason = null, updated_at = now() where id = $1 and attention_reason = $2`, [taskId, MISMATCH]);
  return (rowCount ?? 0) > 0;
}

/** Эту запись уже отвергали: refused — отпечаток её слов из журнала. */
export async function refusedBefore(db: Queryable, taskId: string, refused: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from audit.journal where object_type = 'task' and object_id = $1 and action = 'tasks.edit' and details->>'refusedText' = $2 limit 1`, [taskId, refused]);
  return (rowCount ?? 0) > 0;
}
