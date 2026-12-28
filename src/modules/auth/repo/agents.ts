import type { Queryable } from '../../../db/pool.ts';

/** Роль ключа подключения: agent — агент учётной системы, messenger — бот мессенджера. */
export type ConnectorRole = 'agent' | 'messenger' | 'assistant';

export interface AgentRow {
  agent_id: string;
  org_id: string;
  name: string;
  role: ConnectorRole;
}

/** Поиск ключа подключения по отпечатку до входа (организация ещё неизвестна) — через функцию базы. */
export async function agentForToken(db: Queryable, hash: Buffer): Promise<AgentRow | null> {
  const { rows } = await db.query<AgentRow>(`select * from auth.connector_for_token($1)`, [hash]);
  return rows[0] ?? null;
}

export async function insertAgentKey(
  db: Queryable,
  k: { orgId: string; name: string; hash: Buffer; role: ConnectorRole },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into auth.agent_keys (org_id, name, token_hash, role) values ($1, $2, $3, $4) returning id`,
    [k.orgId, k.name, k.hash, k.role],
  );
  return rows[0]!.id;
}

export async function revokeAgentKey(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`update auth.agent_keys set revoked_at = now() where id = $1 and revoked_at is null`, [id]);
  return (rowCount ?? 0) > 0;
}

/** Учётка бота мессенджера (действующая — раньше отозванных). null — бота у организации не было. */
export async function messengerId(db: Queryable): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select id from auth.agent_keys where role = 'messenger' order by revoked_at is null desc, created_at desc limit 1`);
  return rows[0]?.id ?? null;
}
