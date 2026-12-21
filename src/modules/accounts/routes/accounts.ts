import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { accountCard, findAccounts, houseCard } from '../service/accounts.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type ListQuery = { q: string; houseId?: string; limit?: number; offset?: number };

export async function accountsRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: ListQuery }>('/accounts', opts('listAccounts'), async (req) =>
    inOrg(ctx, req, (db, me) => findAccounts(db, me, req.query)),
  );
  app.get<{ Params: { accountId: string } }>('/accounts/:accountId', opts('getAccountCard'), async (req) =>
    inOrg(ctx, req, (db, me) => accountCard(db, me, req.params.accountId)),
  );
  app.get<{ Params: { houseId: string } }>('/houses/:houseId/card', opts('getHouseCard'), async (req) =>
    inOrg(ctx, req, (db, me) => houseCard(db, me, req.params.houseId)),
  );
}
