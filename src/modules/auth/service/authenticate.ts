import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import type { Principal } from '../../rights/index.ts';
import { findPrincipal } from '../../people/index.ts';
import { bearerToken, type IdentityProvider } from './identity.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Вход: ключ → способ входа → сотрудник из нашей базы. Неизвестный или неактивный — никто. */
export function createAuthenticator(pool: pg.Pool | null, provider: IdentityProvider) {
  return async (request: FastifyRequest): Promise<Principal | null> => {
    const token = bearerToken(request);
    if (!token || !pool) return null;
    const identity = await provider.verify(token);
    if (!identity || !UUID.test(identity.orgId)) return null;
    return withOrg(pool, identity.orgId, (db) => findPrincipal(db, identity.subject));
  };
}
