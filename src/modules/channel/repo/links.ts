import type { Queryable } from '../../../db/pool.ts';

export interface LinkRow {
  taskId: string;
  channel: string;
  chatId: string;
  number: number;
  notifiedStatus: string;
}

/** Связать задачу с диалогом. Номер для жителя — следующий в организации. */
export async function addLink(db: Queryable, orgId: string, l: { taskId: string; channel: string; chatId: string; residentId: string }): Promise<number> {
  await db.query(`select pg_advisory_xact_lock(hashtext('channel.task_links:' || $1))`, [orgId]);
  const { rows } = await db.query<{ number: number }>(
    `insert into channel.task_links (task_id, org_id, channel, chat_id, resident_id, number)
     select $1, $2, $3, $4, $5, coalesce(max(number), 0) + 1 from channel.task_links
     returning number`,
    [l.taskId, orgId, l.channel, l.chatId, l.residentId],
  );
  return rows[0]!.number;
}

export async function residentLinks(db: Queryable, residentId: string, limit: number): Promise<LinkRow[]> {
  const { rows } = await db.query<LinkRow>(
    `select task_id as "taskId", channel, chat_id as "chatId", number, notified_status as "notifiedStatus"
     from channel.task_links where resident_id = $1 order by created_at desc limit $2`,
    [residentId, limit],
  );
  return rows;
}

/** Заявки, о ходе которых жителю ещё будет что сказать (за последние 30 дней). Занятые другим запросом пропускаются. */
export async function openLinks(db: Queryable, limit: number): Promise<LinkRow[]> {
  const { rows } = await db.query<LinkRow>(
    `select task_id as "taskId", channel, chat_id as "chatId", number, notified_status as "notifiedStatus"
     from channel.task_links where notified_status not in ('closed', 'cancelled') and created_at > now() - interval '30 days'
     order by created_at desc limit $1 for update skip locked`,
    [limit],
  );
  return rows;
}

export async function markNotified(db: Queryable, taskId: string, status: string): Promise<void> {
  await db.query(`update channel.task_links set notified_status = $2 where task_id = $1`, [taskId, status]);
}

export async function linkOf(db: Queryable, taskId: string): Promise<LinkRow | null> {
  const { rows } = await db.query<LinkRow>(
    `select task_id as "taskId", channel, chat_id as "chatId", number, notified_status as "notifiedStatus"
     from channel.task_links where task_id = $1`, [taskId]);
  return rows[0] ?? null;
}
