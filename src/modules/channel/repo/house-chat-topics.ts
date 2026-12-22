// Сводка домового чата: темы без имён и цитат (channel.house_chat_topics), 7 дней.
import type { Queryable } from '../../../db/pool.ts';
import type { TopicState } from '../service/house-chat/fold.ts';

const COLS = `id, problem, summary, zone, hazard, confidence::float as confidence, status, status_at as "statusAt", reason, reporters,
  first_at as "firstAt", last_at as "lastAt", task_id as "taskId"`;
type Row = Omit<TopicState, 'statusAt' | 'firstAt' | 'lastAt' | 'reporters' | 'present'> & {
  id: string; statusAt: Date; firstAt: Date; lastAt: Date; reporters: { key: string; at: string }[];
};

const fromRow = (r: Row): TopicState & { id: string } => ({
  ...r, statusAt: r.statusAt.getTime(), firstAt: r.firstAt.getTime(), lastAt: r.lastAt.getTime(), present: true,
  reporters: r.reporters.map((x) => ({ key: x.key, at: Date.parse(x.at) })),
});

/** Темы, о которых сейчас пишут (кроме законченных), свежие первыми. */
export async function activeTopics(db: Queryable, chatId: string, limit: number): Promise<(TopicState & { id: string })[]> {
  const { rows } = await db.query<Row>(
    `select ${COLS} from channel.house_chat_topics where house_chat_id = $1 and status <> 'closed' and last_at > now() - interval '7 days'
     order by last_at desc, id limit $2`, [chatId, limit]);
  return rows.map(fromRow);
}

export async function topicsByIds(db: Queryable, ids: string[]): Promise<(TopicState & { id: string })[]> {
  const { rows } = await db.query<Row>(`select ${COLS} from channel.house_chat_topics where id = any($1::uuid[])`, [ids]);
  return rows.map(fromRow);
}

export async function saveTopic(db: Queryable, orgId: string, chatId: string, t: TopicState): Promise<string> {
  const reporters = JSON.stringify(t.reporters.map((r) => ({ key: r.key, at: new Date(r.at).toISOString() })));
  const iso = (ms: number) => new Date(ms).toISOString();
  const values = [t.problem, t.summary, t.zone, t.hazard, t.confidence, t.status, iso(t.statusAt), t.reason, reporters, iso(t.firstAt), iso(t.lastAt)];
  if (t.id) {
    await db.query(
      `update channel.house_chat_topics set problem = $2, summary = $3, zone = $4, hazard = $5, confidence = $6, status = $7, status_at = $8,
         reason = $9, reporters = $10, first_at = $11, last_at = $12 where id = $1`, [t.id, ...values]);
    return t.id;
  }
  const { rows } = await db.query<{ id: string }>(
    `insert into channel.house_chat_topics (org_id, house_chat_id, problem, summary, zone, hazard, confidence, status, status_at, reason,
       reporters, first_at, last_at) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`, [orgId, chatId, ...values]);
  return rows[0]!.id;
}

export async function linkTask(db: Queryable, topicId: string, taskId: string): Promise<void> {
  await db.query(
    `update channel.house_chat_topics set status = 'task', status_at = now(), reason = null, task_id = $2, task_created_at = now() where id = $1`,
    [topicId, taskId]);
}

/** Сколько задач из чата создано с начала суток по времени организации. */
export async function tasksToday(db: Queryable, chatId: string, timeZone: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from channel.house_chat_topics
     where house_chat_id = $1 and task_created_at >= date_trunc('day', now() at time zone $2) at time zone $2`, [chatId, timeZone]);
  return rows[0]!.n;
}

/** Темы с задачей (по чату или по всей организации) — чтобы закончить тему вслед за задачей. */
export async function topicsWithTask(db: Queryable, chatId: string | null): Promise<{ id: string; taskId: string }[]> {
  const { rows } = await db.query<{ id: string; taskId: string }>(
    `select id, task_id as "taskId" from channel.house_chat_topics
     where status = 'task' and task_id is not null and ($1::uuid is null or house_chat_id = $1)`, [chatId]);
  return rows;
}

export async function setStatus(db: Queryable, ids: string[], status: TopicState['status']): Promise<void> {
  if (ids.length > 0) await db.query(`update channel.house_chat_topics set status = $2, status_at = now() where id = any($1::uuid[])`, [ids, status]);
}

/** Задачу отменили больше суток назад — тема закончена, новые жалобы начнут новую. */
export async function closeMuted(db: Queryable): Promise<void> {
  await db.query(`update channel.house_chat_topics set status = 'closed', status_at = now() where status = 'muted' and status_at < now() - interval '24 hours'`);
}

export async function closeTopics(db: Queryable, chatId: string): Promise<void> {
  await db.query(`update channel.house_chat_topics set status = 'closed', status_at = now() where house_chat_id = $1 and status <> 'closed'`, [chatId]);
}

/** Сводка хранится 7 дней; тема открытой задачи — пока задача не закончена. */
export async function purgeTopics(db: Queryable): Promise<void> {
  await db.query(`delete from channel.house_chat_topics where last_at < now() - interval '7 days' and status <> 'task'`);
}

export async function weekTopics(db: Queryable, chatIds: string[]): Promise<(TopicState & { id: string; chatId: string })[]> {
  const { rows } = await db.query<Row & { chatId: string }>(
    `select ${COLS}, house_chat_id as "chatId" from channel.house_chat_topics
     where house_chat_id = any($1::uuid[]) and last_at > now() - interval '7 days' and jsonb_array_length(reporters) > 0
     order by last_at desc limit 200`, [chatIds]);
  return rows.map((r) => ({ ...fromRow(r), chatId: r.chatId }));
}
