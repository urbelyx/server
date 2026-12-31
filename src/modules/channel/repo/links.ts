import type { Queryable } from '../../../db/pool.ts';

export interface LinkRow {
  taskId: string;
  channel: string;
  chatId: string;
  number: number;
  notifiedStatus: string;
}

/** Связать задачу с диалогом. Житель видит тот же номер, что и сотрудники в панели и приложении. */
export async function addLink(db: Queryable, orgId: string, l: { taskId: string; channel: string; chatId: string; residentId: string }): Promise<number> {
  const { rows } = await db.query<{ number: number }>(
    `insert into channel.task_links (task_id, org_id, channel, chat_id, resident_id, number)
     select t.id, $2, $3, $4, $5, t.number from core.tasks t where t.id = $1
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

/** Заявки жителя, о которых он может писать «опять»: в работе или завершённые не раньше месяца назад. Сначала последние. */
export async function recentTasks(db: Queryable, residentId: string): Promise<{ taskId: string; number: number }[]> {
  const { rows } = await db.query<{ taskId: string; number: number }>(
    `select l.task_id as "taskId", l.number from channel.task_links l join core.tasks t on t.id = l.task_id
     where l.resident_id = $1 and (t.status not in ('closed', 'cancelled') or t.updated_at > now() - interval '30 days')
     order by l.created_at desc limit 5`,
    [residentId],
  );
  return rows;
}

/** Последняя заявка, о выполнении которой жителю сообщили за трое суток. Закрытые без выезда оценить не просили. */
export async function lastDone(db: Queryable, residentId: string): Promise<number | null> {
  const { rows } = await db.query<{ number: number }>(
    `select l.number from channel.task_links l join core.tasks t on t.id = l.task_id
     where l.resident_id = $1 and l.notified_status = 'closed' and not t.quiet and t.status = 'closed' and t.resolution_kind is null
       and t.closed_at > now() - interval '3 days'
     order by t.closed_at desc limit 1`,
    [residentId],
  );
  return rows[0]?.number ?? null;
}

export interface NewsRow {
  taskId: string;
  channel: string;
  chatId: string;
  number: number;
  title: string;
  status: 'in_progress' | 'closed' | 'cancelled';
  resolution: 'consultation' | 'solved_by_phone' | 'outage' | 'contacts_given' | 'passed_to_partner' | null;
  /** Чьи контакты дали или кому передали обращение. */
  partner: { title: string; phone: string | null; hours: string | null } | null;
}

/**
 * Заявки, о которых жителю есть что сказать: сейчас в работе, закрыты или отменены, а он этого ещё не знает.
 * Сколько бы ни было других открытых заявок и как давно ни подана эта — она в выборке; сначала давние новости.
 * notified_status — последнее, о чём сказано: после возврата на доработку «взята в работу» не повторяется.
 * outage — о связи с отключением сказано; если обращение потом направят на ремонт, новости о нём пойдут как обычно.
 * «Тихие» (перенесённые, только учёт) — никогда. Занятые другим запросом пропускаются.
 */
export async function linksWithNews(db: Queryable, limit: number): Promise<NewsRow[]> {
  const { rows } = await db.query<NewsRow>(
    `select l.task_id as "taskId", l.channel, l.chat_id as "chatId", l.number, t.title, t.status, t.resolution_kind as resolution,
       (select json_build_object('title', p.title, 'phone', h.phone, 'hours', h.hours)
        from core.partner_referrals h join core.partner_orgs p on p.id = h.partner_id where h.task_id = t.id) as partner
     from channel.task_links l join core.tasks t on t.id = l.task_id
     where l.notified_status not in ('closed', 'cancelled') and not t.quiet
       and t.status in ('in_progress', 'closed', 'cancelled') and t.status <> l.notified_status
       and not (l.notified_status = 'outage' and coalesce(t.resolution_kind, '') = 'outage')
     order by t.updated_at, l.task_id limit $1 for update of l skip locked`,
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
