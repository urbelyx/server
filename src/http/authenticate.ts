import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withOrg } from '../db/pool.ts';
import { bearerToken, type IdentityProvider } from '../modules/auth/index.ts';
import { findPrincipal } from '../modules/people/index.ts';
import type { Principal } from '../modules/rights/index.ts';

const AGENT_ROLE = 'agent';

/** Агент подключений: только роль agent, без служб и без входа сотрудника. Роль agent у людей не действует. */
const agentPrincipal = (orgId: string, agentId: string): Principal => ({
  userId: agentId, orgId, name: 'Агент подключений', roles: [AGENT_ROLE], memberships: [], sessionId: null, mustChangePassword: false,
});

/** Ключ → вход (организация и сотрудник) → активный сотрудник из нашей базы с ролями и службами. */
export function createAuthenticator(pool: pg.Pool | null, provider: IdentityProvider) {
  return async (request: FastifyRequest): Promise<Principal | null> => {
    const token = bearerToken(request);
    if (!token || !pool) return null;
    const identity = await provider.verify(token);
    if (!identity) return null;
    if (identity.kind === 'agent') return agentPrincipal(identity.orgId, identity.personId);
    const person = await withOrg(pool, identity.orgId, (db) => findPrincipal(db, identity.personId));
    return person
      ? { ...person, roles: person.roles.filter((r) => r !== AGENT_ROLE), sessionId: identity.sessionId, mustChangePassword: identity.mustChangePassword }
      : null;
  };
}
