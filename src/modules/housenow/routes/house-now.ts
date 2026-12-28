import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { houseNow } from '../service/house-now.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function houseNowRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Params: { houseId: string } }>('/houses/:houseId/now', opts('getHouseNow'), async (req) =>
    inOrg(ctx, req, (db, me) => houseNow(db, me, req.params.houseId)));
}
