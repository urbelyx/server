import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withOrg } from '../db/pool.ts';
import { bearerToken, sessionGate, touchSession, type IdentityProvider } from '../modules/auth/index.ts';
import { findPrincipal } from '../modules/people/index.ts';
import type { Principal } from '../modules/rights/index.ts';
import { standInsOf } from '../modules/services/index.ts';

/** Роли программ-подключений. У людей они не действуют. */
const CONNECTOR_ROLES = new Set(['agent', 'messenger', 'assistant']);
const CONNECTOR_NAMES: Record<string, string> = { agent: 'Агент подключений', messenger: 'Бот мессенджера', assistant: 'Помощник подсказок' };

/** Подключение (агент, бот): только роль своего ключа, без служб и без входа сотрудника. */
const connectorPrincipal = (orgId: string, agentId: string, role: string): Principal => ({
  userId: agentId, orgId, name: CONNECTOR_NAMES[role] ?? role, roles: [role], memberships: [], sessionId: null, mustChangePassword: false,
});

/** Ключ → вход (организация и сотрудник) → активный сотрудник из нашей базы с ролями и службами. */
export function createAuthenticator(pool: pg.Pool | null, provider: IdentityProvider) {
  return async (request: FastifyRequest): Promise<Principal | null> => {
    const token = bearerToken(request);
    if (!token || !pool) return null;
    const identity = await provider.verify(token);
    if (!identity) return null;
    if (identity.kind === 'agent') return connectorPrincipal(identity.orgId, identity.personId, identity.connectorRole ?? 'agent');
    const person = await withOrg(pool, identity.orgId, async (db) => {
      const found = await findPrincipal(db, identity.personId);
      if (!found) return null;
      if (identity.sessionId) await touchSession(db, identity.sessionId, request.ip ?? null);
      const roles = found.roles.filter((r) => !CONNECTOR_ROLES.has(r));
      return { ...found, roles, standIns: await standInsOf(db, found.userId), ...(await sessionGate(db, identity.sessionId, roles)) };
    });
    return person ? { ...person, sessionId: identity.sessionId, mustChangePassword: identity.mustChangePassword } : null;
  };
}
