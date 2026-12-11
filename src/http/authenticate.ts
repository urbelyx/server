import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withOrg } from '../db/pool.ts';
import { bearerToken, type IdentityProvider } from '../modules/auth/index.ts';
import { findPrincipal } from '../modules/people/index.ts';
import type { Principal } from '../modules/rights/index.ts';

/** Ключ → вход (организация и сотрудник) → активный сотрудник из нашей базы с ролями и службами. */
export function createAuthenticator(pool: pg.Pool | null, provider: IdentityProvider) {
  return async (request: FastifyRequest): Promise<Principal | null> => {
    const token = bearerToken(request);
    if (!token || !pool) return null;
    const identity = await provider.verify(token);
    if (!identity) return null;
    const person = await withOrg(pool, identity.orgId, (db) => findPrincipal(db, identity.personId));
    return person
      ? { ...person, sessionId: identity.sessionId, mustChangePassword: identity.mustChangePassword }
      : null;
  };
}
