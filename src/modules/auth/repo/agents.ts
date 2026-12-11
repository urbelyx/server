import type { Queryable } from '../../../db/pool.ts';

export interface AgentRow {
  agent_id: string;
  org_id: string;
  name: string;
}

/** Поиск агента по отпечатку ключа до входа (организация ещё неизвестна) — через функцию базы. */
export async function agentForToken(db: Queryable, hash: Buffer): Promise<AgentRow | null> {
  const { rows } = await db.query<AgentRow>(`select * from auth.agent_for_token($1)`, [hash]);
  return rows[0] ?? null;
}

export async function insertAgentKey(db: Queryable, k: { orgId: string; name: string; hash: Buffer }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into auth.agent_keys (org_id, name, token_hash) values ($1, $2, $3) returning id`,
    [k.orgId, k.name, k.hash],
  );
  return rows[0]!.id;
}

export async function revokeAgentKey(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`update auth.agent_keys set revoked_at = now() where id = $1 and revoked_at is null`, [id]);
  return (rowCount ?? 0) > 0;
}
