import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { record } from '../../journal/index.ts';
import { insertAgentKey, revokeAgentKey, type ConnectorRole } from '../repo/agents.ts';
import { AGENT_PREFIX } from './identity.ts';
import { newToken, hashToken } from './token.ts';

/**
 * Выдать ключ подключению организации. Ключ показывается один раз; в базе — только отпечаток.
 * Ключ даёт одну роль: agent (право integration.push) или messenger (право channel.exchange) — не данные людей.
 */
export async function issueAgentKey(
  pool: pg.Pool,
  orgId: string,
  name: string,
  role: ConnectorRole = 'agent',
): Promise<{ id: string; token: string }> {
  const token = AGENT_PREFIX + newToken().token;
  return withOrg(pool, orgId, async (db) => {
    const id = await insertAgentKey(db, { orgId, name, hash: hashToken(token), role });
    await record(db, { orgId, actorId: null, action: 'auth.agent_key_issued', objectType: 'agent', objectId: id, details: { role } });
    return { id, token };
  });
}

export async function revokeAgent(pool: pg.Pool, orgId: string, id: string): Promise<boolean> {
  return withOrg(pool, orgId, async (db) => {
    const done = await revokeAgentKey(db, id);
    if (done) await record(db, { orgId, actorId: null, action: 'auth.agent_key_revoked', objectType: 'agent', objectId: id, details: {} });
    return done;
  });
}
