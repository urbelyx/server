// Переписка с жителем по задаче, его оценка и связь «номер заявки жителя → задача».
import type { Queryable } from '../../../db/pool.ts';

export type Side = 'resident' | 'staff';
export type MessageKind = 'message' | 'call_request';

export interface MessageRow {
  id: string;
  from: Side;
  kind: MessageKind;
  text: string | null;
  authorId: string | null;
  createdAt: Date;
}

export async function insertMessage(
  db: Queryable, m: { orgId: string; taskId: string; side: Side; kind?: MessageKind; text: string | null; authorId?: string | null },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into channel.task_messages (org_id, task_id, side, kind, text, author_id) values ($1, $2, $3, $4, $5, $6) returning id`,
    [m.orgId, m.taskId, m.side, m.kind ?? 'message', m.text, m.authorId ?? null],
  );
  return rows[0]!.id;
}

export async function messagesOf(db: Queryable, taskId: string): Promise<MessageRow[]> {
  const { rows } = await db.query<MessageRow>(
    `select id, side as "from", kind, text, author_id as "authorId", created_at as "createdAt"
     from channel.task_messages where task_id = $1 order by created_at, id`,
    [taskId],
  );
  return rows;
}

/** Просьба связаться уже есть, и сотрудник на неё ещё не отвечал. */
export async function callPending(db: Queryable, taskId: string): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from channel.task_messages m where m.task_id = $1 and m.kind = 'call_request'
       and not exists (select 1 from channel.task_messages s where s.task_id = $1 and s.side = 'staff' and s.created_at > m.created_at) limit 1`,
    [taskId],
  );
  return rows.length > 0;
}

/** Задача по номеру заявки, если её подал этот житель. Чужой номер — null. */
export async function ownTask(db: Queryable, residentId: string, number: number): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select task_id as id from channel.task_links where resident_id = $1 and number = $2`, [residentId, number]);
  return rows[0]?.id ?? null;
}

export interface RatingRow {
  score: number;
  comment: string | null;
  createdAt: Date;
}

export async function ratingOf(db: Queryable, taskId: string): Promise<RatingRow | null> {
  const { rows } = await db.query<RatingRow>(
    `select score, comment, created_at as "createdAt" from channel.task_ratings where task_id = $1`, [taskId]);
  return rows[0] ?? null;
}

/** Одна оценка на заявку: повторная не принимается (false). */
export async function insertRating(db: Queryable, r: { orgId: string; taskId: string; residentId: string; score: number }): Promise<boolean> {
  const { rowCount } = await db.query(
    `insert into channel.task_ratings (task_id, org_id, resident_id, score) values ($1, $2, $3, $4) on conflict (task_id) do nothing`,
    [r.taskId, r.orgId, r.residentId, r.score],
  );
  return rowCount === 1;
}

export async function setRatingComment(db: Queryable, taskId: string, comment: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update channel.task_ratings set comment = $2 where task_id = $1 and comment is null`, [taskId, comment]);
  return rowCount === 1;
}
