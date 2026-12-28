import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { listHouseServices, type HouseService } from '../repo/services.ts';
import { search } from '../service/houses.ts';
import { setOwner, standingCard, type OwnerInput } from '../service/owner.ts';
import { replaceServices } from '../service/services.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function housesRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: { q?: string; limit?: number } }>('/houses', opts('listHouses'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await search(db, req.query.q, req.query.limit ?? 20) })),
  );
  app.get('/houses/services', opts('listHouseServices'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await listHouseServices(db) })),
  );
  app.put<{ Body: { items: HouseService[] } }>('/houses/services', opts('replaceHouseServices'), async (req) =>
    inOrg(ctx, req, (db, me) => replaceServices(db, me, req.body.items)),
  );
  app.get<{ Params: { houseId: string }; Querystring: { workTypeId?: string } }>('/houses/:houseId/standing', opts('getHouseStanding'), async (req) =>
    inOrg(ctx, req, (db) => standingCard(db, req.params.houseId, req.query.workTypeId)),
  );
  app.post<{ Params: { houseId: string }; Body: OwnerInput }>('/houses/:houseId/owner', opts('setHouseOwner'), async (req) =>
    inOrg(ctx, req, (db, me) => setOwner(db, me, req.params.houseId, req.body)),
  );
}
