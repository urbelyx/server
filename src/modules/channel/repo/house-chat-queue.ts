// Очередь домовых чатов: обезличенные сообщения (живут до разбора) и пачки помощнику (ИИ).
import type { Queryable } from '../../../db/pool.ts';

export interface QueuedMessage {
  id: string;
  authorKey: string;
  text: string;
  sentAt: Date;
}

const MSG = `id, author_key as "authorKey", text, sent_at as "sentAt"`;

/** Сколько сообщений ждёт разбора: всего и от этого автора; есть ли такое же от него. */
export async function pendingStats(db: Queryable, chatId: string, authorKey: string, text: string) {
  const { rows } = await db.query<{ total: number; own: number; same: boolean }>(
    `select count(*)::int as total, count(*) filter (where author_key = $2)::int as own,
       coalesce(bool_or(author_key = $2 and text = $3), false) as same
     from channel.house_chat_messages where house_chat_id = $1 and batch_id is null`, [chatId, authorKey, text]);
  return rows[0]!;
}

export async function addMessage(db: Queryable, orgId: string, chatId: string, m: { authorKey: string; text: string; sentAt: string }): Promise<void> {
  await db.query(
    `insert into channel.house_chat_messages (org_id, house_chat_id, author_key, text, sent_at) values ($1, $2, $3, $4, $5)`,
    [orgId, chatId, m.authorKey, m.text, m.sentAt]);
}

/** Разобрать не позже чем через waitMs (раньше назначенное не откладывается). */
export async function schedule(db: Queryable, chatId: string, waitMs: number, urgent: boolean): Promise<void> {
  await db.query(
    `update channel.house_chats set urgent = urgent or $3,
       process_after = least(process_after, clock_timestamp() + make_interval(secs => $2::float / 1000)) where id = $1`, [chatId, waitMs, urgent]);
}

const NO_LIVE = `not exists (select 1 from channel.house_chat_batches b where b.house_chat_id = c.id and b.status = 'taken')`;

/** Чаты, которые пора разобрать помощнику, под блокировкой. */
export async function dueChats(db: Queryable, limit: number, maxAttempts: number): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select c.id from channel.house_chats c where c.process_after <= clock_timestamp() and c.house_id is not null and c.attempts < $2 and ${NO_LIVE}
     order by c.urgent desc, c.process_after limit $1 for update of c skip locked`, [limit, maxAttempts]);
  return rows.map((r) => r.id);
}

/** Чаты, по которым помощник не ответил: попытки кончились или пачку давно никто не забирает (опасное — быстрее). */
export async function abandonedChats(db: Queryable, p: { attempts: number; waitMs: number; urgentAttempts: number; urgentWaitMs: number }): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select c.id from channel.house_chats c where c.process_after is not null and c.house_id is not null and ${NO_LIVE}
       and (c.attempts >= case when c.urgent then $1::int else $2::int end
         or c.process_after < clock_timestamp() - make_interval(secs => case when c.urgent then $3::float else $4::float end / 1000))
     for update of c skip locked`, [p.urgentAttempts, p.attempts, p.urgentWaitMs, p.waitMs]);
  return rows.map((r) => r.id);
}

export async function pendingMessages(db: Queryable, chatId: string, limit: number): Promise<QueuedMessage[]> {
  const { rows } = await db.query<QueuedMessage>(
    `select ${MSG} from channel.house_chat_messages where house_chat_id = $1 and batch_id is null order by seq limit $2`, [chatId, limit]);
  return rows;
}

export async function batchMessages(db: Queryable, batchId: string): Promise<QueuedMessage[]> {
  const { rows } = await db.query<QueuedMessage>(`select ${MSG} from channel.house_chat_messages where batch_id = $1 order by seq`, [batchId]);
  return rows;
}

export async function deleteMessages(db: Queryable, ids: string[]): Promise<void> {
  await db.query(`delete from channel.house_chat_messages where id = any($1::uuid[])`, [ids]);
}

export async function insertBatch(
  db: Queryable, orgId: string, b: { chatId: string; topicIds: string[]; messageIds: string[]; waitMs: number },
): Promise<{ id: string; deadlineAt: Date }> {
  const { rows } = await db.query<{ id: string; deadlineAt: Date }>(
    `insert into channel.house_chat_batches (org_id, house_chat_id, topic_ids, deadline_at)
     values ($1, $2, $3, clock_timestamp() + make_interval(secs => $4::float / 1000)) returning id, deadline_at as "deadlineAt"`,
    [orgId, b.chatId, b.topicIds, b.waitMs]);
  await db.query(`update channel.house_chat_messages set batch_id = $1 where id = any($2::uuid[])`, [rows[0]!.id, b.messageIds]);
  return rows[0]!;
}

export interface BatchRow {
  id: string;
  chatId: string;
  topicIds: string[];
  status: 'taken' | 'answered' | 'failed' | 'late' | 'stale';
  expired: boolean;
}

export async function getBatch(db: Queryable, id: string): Promise<BatchRow | null> {
  const { rows } = await db.query<BatchRow>(
    `select id, house_chat_id as "chatId", topic_ids as "topicIds", status, deadline_at < clock_timestamp() as expired
     from channel.house_chat_batches where id = $1`, [id]);
  return rows[0] ?? null;
}

export interface BatchEnd {
  status: BatchRow['status'];
  error?: string | null;
  model?: string | null;
  latencyMs?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

export async function endBatch(db: Queryable, id: string, e: BatchEnd): Promise<void> {
  await db.query(
    `update channel.house_chat_batches set status = $2, error = $3, model = $4, latency_ms = $5, input_tokens = $6, output_tokens = $7,
       answered_at = clock_timestamp() where id = $1`,
    [id, e.status, e.error ?? null, e.model ?? null, e.latencyMs ?? null, e.inputTokens ?? null, e.outputTokens ?? null]);
}

/** Чаты с просроченной пачкой, под блокировкой: сначала чат, потом пачка — тот же порядок, что у ответа помощника. */
export async function expiredBatches(db: Queryable): Promise<{ chatId: string; batchId: string }[]> {
  const { rows } = await db.query<{ id: string }>(
    `select c.id from channel.house_chats c where exists (select 1 from channel.house_chat_batches b
       where b.house_chat_id = c.id and b.status = 'taken' and b.deadline_at < clock_timestamp()) for update of c skip locked`);
  if (rows.length === 0) return [];
  const live = await db.query<{ chatId: string; batchId: string }>(
    `select house_chat_id as "chatId", id as "batchId" from channel.house_chat_batches
     where house_chat_id = any($1::uuid[]) and status = 'taken' and deadline_at < clock_timestamp()`, [rows.map((r) => r.id)]);
  return live.rows;
}

/** Вернуть сообщения пачки в очередь после неудачи; следующая попытка — с паузой. */
export async function releaseBatch(db: Queryable, chatId: string, batchId: string, pauseMs: number): Promise<void> {
  await db.query(`update channel.house_chat_messages set batch_id = null where batch_id = $1`, [batchId]);
  await db.query(
    `update channel.house_chats set attempts = attempts + 1,
       process_after = clock_timestamp() + make_interval(secs => $2::float * (attempts + 1) / 1000) where id = $1`, [chatId, pauseMs]);
}

/** Пачка выдана: если остались ещё сообщения — разобрать их следующей пачкой. */
export async function afterTake(db: Queryable, chatId: string): Promise<void> {
  await db.query(
    `update channel.house_chats c set process_after = case when exists (select 1 from channel.house_chat_messages m
       where m.house_chat_id = c.id and m.batch_id is null) then clock_timestamp() end where c.id = $1`, [chatId]);
}

/** Разбор удался: счётчик неудач и признак опасности сбрасываются (кроме накопленного за это время). */
export async function afterSuccess(db: Queryable, chatId: string): Promise<void> {
  await db.query(`update channel.house_chats set attempts = 0, urgent = urgent and process_after is not null where id = $1`, [chatId]);
}

/** Сбросить всё неразобранное (чат отвязан, привязан к другому дому, галочка снята). Без chatId — по всей организации. */
export async function dropQueue(db: Queryable, chatId: string | null): Promise<void> {
  await db.query(
    `update channel.house_chats set process_after = null, urgent = false, attempts = 0
     where ($1::uuid is null or id = $1) and (process_after is not null or urgent or attempts > 0)`, [chatId]);
  await db.query(`update channel.house_chat_batches set status = 'stale' where ($1::uuid is null or house_chat_id = $1) and status = 'taken'`, [chatId]);
  await db.query(`delete from channel.house_chat_messages where $1::uuid is null or house_chat_id = $1`, [chatId]);
}

/** Сообщения не хранятся дольше окна, что бы ни случилось; учёт пачек — 30 дней. */
export async function purgeQueue(db: Queryable, messageMinutes: number): Promise<void> {
  await db.query(
    `delete from channel.house_chat_messages where created_at < clock_timestamp() - make_interval(mins => $1::int)`, [messageMinutes]);
  await db.query(
    `delete from channel.house_chat_batches b where b.created_at < now() - interval '30 days' and b.status <> 'taken'
       and not exists (select 1 from channel.house_chat_messages m where m.batch_id = b.id)`);
}
