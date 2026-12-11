import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { search } from '../service/houses.ts';

export async function housesRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  const opts = { config: { operationId: 'listHouses' }, schema: schemaFor('listHouses') };
  app.get<{ Querystring: { q?: string; limit?: number } }>('/houses', opts, async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await search(db, req.query.q, req.query.limit ?? 20) })),
  );
}
