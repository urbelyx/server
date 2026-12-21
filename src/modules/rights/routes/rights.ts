import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { loadContract } from '../../../contract/index.ts';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { grantsForRoles } from '../service/grants.ts';

export interface Features {
  messengerLogin: boolean; aiSuggestions: boolean; residentReplies: boolean;
  residentAccounts: boolean; meterReminders: boolean; readingsExport: boolean;
}
/** Включённые функции организации — подставляет приложение (модуль settings), чтобы rights не зависел от него. */
export interface RightsOptions extends ModuleContext { features?: (db: PoolClient) => Promise<Features> }

const OFF: Features = {
  messengerLogin: false, aiSuggestions: false, residentReplies: false, residentAccounts: false, meterReminders: false, readingsExport: false,
};

export async function rightsRoutes(app: FastifyInstance, opts: RightsOptions): Promise<void> {
  app.get('/me', { config: { operationId: 'getMe' } }, async (request) => {
    // Доступ уже проверен по договору, без входа сюда не попасть.
    const p = request.principal!;
    const memberships = p.memberships.map((m) => ({ serviceId: m.serviceId, serviceName: m.serviceName ?? '', position: m.position }));
    const load = opts.features;
    const features = load && opts.pool ? await inOrg(opts, request, (db) => load(db)) : OFF;
    return { userId: p.userId, orgId: p.orgId, name: p.name, login: p.login ?? null, roles: p.roles, grants: grantsForRoles(p.roles), memberships, features };
  });

  app.get('/rights/catalog', { config: { operationId: 'getRightsCatalog' } }, async () => {
    const { permissions, roles } = loadContract();
    return { permissions, roles };
  });
}
