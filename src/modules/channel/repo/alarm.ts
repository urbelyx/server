import type { Queryable } from '../../../db/pool.ts';

/**
 * Дошла ли опасность до диспетчера: живая заявка жителя с отметкой опасности создана или обновлена в этой же операции. Проверяется итог,
 * а не путь: какой бы шаг разговора ни шёл, без отметки сигнала не будет.
 */
export async function alarmTold(db: Queryable, residentId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from channel.task_links l join core.tasks t on t.id = l.task_id
     where l.resident_id = $1 and t.hazard is not null and not t.quiet and t.status in ('new', 'assigned', 'in_progress', 'done')
       and t.updated_at >= now() limit 1`, [residentId]);
  return (rowCount ?? 0) > 0;
}

/** Номер последней заявки этого диалога в ключе источника («max:диалог:3») — по самим заявкам: состояние разговора могло испортиться. */
export async function lastSeq(db: Queryable, channel: string, chatId: string): Promise<number> {
  const { rows } = await db.query<{ seq: number }>(
    `select coalesce(max(substring(t.source_external_id from ':(\\d{1,9})$')::int), 0) as seq
     from channel.task_links l join core.tasks t on t.id = l.task_id
     where l.channel = $1 and l.chat_id = $2 and t.source_kind = 'messenger'`, [channel, chatId]);
  return rows[0]!.seq;
}
