import type { Queryable } from '../../../db/pool.ts';

export type TopicStatus = 'draft' | 'agreed' | 'off';
export interface Topic {
  code: string;
  title: string;
  hint: string | null;
  answer: string | null;
  buttons: string[];
  status: TopicStatus;
  updatedAt: string;
}
export type TopicUpdate = Omit<Topic, 'code' | 'updatedAt'>;
/** Драйвер pg отдаёт timestamptz как Date; наружу — строка ISO 8601, как в договоре. */
type DbTopic = Omit<Topic, 'updatedAt'> & { updatedAt: Date };
const toTopic = (t: DbTopic): Topic => ({ ...t, updatedAt: t.updatedAt.toISOString() });

const SELECT = `select code, title, hint, answer, buttons, status, updated_at as "updatedAt" from channel.reference_topics`;

export async function listTopics(db: Queryable, status?: TopicStatus): Promise<Topic[]> {
  const where = status ? ' where status = $1' : '';
  const { rows } = await db.query<DbTopic>(`${SELECT}${where} order by code`, status ? [status] : []);
  return rows.map(toTopic);
}

export async function getTopic(db: Queryable, code: string): Promise<Topic | null> {
  const { rows } = await db.query<DbTopic>(`${SELECT} where code = $1`, [code]);
  return rows[0] ? toTopic(rows[0]) : null;
}

export async function agreedAmong(db: Queryable, codes: string[]): Promise<Topic[]> {
  if (codes.length === 0) return [];
  const { rows } = await db.query<DbTopic>(`${SELECT} where status = 'agreed' and code = any($1::text[])`, [codes]);
  return rows.map(toTopic);
}

export async function upsertTopic(db: Queryable, orgId: string, code: string, t: TopicUpdate): Promise<Topic> {
  const { rows } = await db.query<DbTopic>(
    `insert into channel.reference_topics (org_id, code, title, hint, answer, buttons, status)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (org_id, code) do update set title = excluded.title, hint = excluded.hint, answer = excluded.answer,
       buttons = excluded.buttons, status = excluded.status, updated_at = now()
     returning code, title, hint, answer, buttons, status, updated_at as "updatedAt"`,
    [orgId, code, t.title, t.hint, t.answer, t.buttons, t.status],
  );
  return toTopic(rows[0]!);
}
