import type { FastifyInstance } from 'fastify';
import { loadContract } from '../../../contract/index.ts';
import { grantsForRoles } from '../service/grants.ts';

export async function rightsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/me', { config: { operationId: 'getMe' } }, async (request) => {
    // Доступ уже проверен по договору, без входа сюда не попасть.
    const p = request.principal!;
    return { userId: p.userId, orgId: p.orgId, name: p.name, roles: p.roles, grants: grantsForRoles(p.roles) };
  });

  app.get('/rights/catalog', { config: { operationId: 'getRightsCatalog' } }, async () => {
    const { permissions, roles } = loadContract();
    return { permissions, roles };
  });
}
