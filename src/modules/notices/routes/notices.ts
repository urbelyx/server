import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { listNotices } from '../repo/notices.ts';

export async function noticesRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  const opts = { config: { operationId: 'listNotices' }, schema: schemaFor('listNotices') };
  app.get('/notices', opts, async (req) => inOrg(ctx, req, async (db) => ({ items: await listNotices(db) })));
}
