import type { FastifyInstance } from 'fastify';
import { schemaFor } from '../../../http/schema.ts';
import type { AppVersion } from '../service/policy.ts';

export async function appVersionRoutes(app: FastifyInstance, opts: { policy: AppVersion }): Promise<void> {
  app.get('/app/version', { config: { operationId: 'getAppVersion' }, schema: schemaFor('getAppVersion') }, async () => opts.policy);
}
