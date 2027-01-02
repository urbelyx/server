// Сказал ли кто-то, что работа по заявке сделана: отчёт с телефона или другая организация.
import type { Queryable } from '../../../db/pool.ts';

/** Отказ и молчание организации работой не считаются; пока она работает — считаются. */
export async function workClaimed(db: Queryable, taskId: string): Promise<boolean> {
  const { rows } = await db.query<{ yes: boolean }>(
    `select exists (select 1 from core.task_reports where task_id = $1)
       or exists (select 1 from core.partner_works where task_id = $1 and (ended_at is null or outcome = 'finished')) as yes`, [taskId]);
  return rows[0]!.yes;
}
