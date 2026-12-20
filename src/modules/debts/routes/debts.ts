import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { normalizeAddress } from '../../houses/index.ts';
import { byMonths, byService, currentSnapshot, houses, totals, type HouseQuery } from '../repo/debts.ts';

interface SummaryQuery { minMonths?: number }
type HousesQuery = Partial<Omit<HouseQuery, 'words'>> & { q?: string };

export async function debtsRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: SummaryQuery }>(
    '/debts/summary',
    { config: { operationId: 'getDebtSummary' }, schema: schemaFor('getDebtSummary') },
    async (req) => inOrg(ctx, req, async (db) => {
      const minMonths = req.query.minMonths ?? 1;
      const snap = await currentSnapshot(db);
      const t = await totals(db, minMonths);
      return { ...snap, minMonths, ...t, byMonths: await byMonths(db), byService: await byService(db, minMonths) };
    }),
  );

  app.get<{ Querystring: HousesQuery }>(
    '/debts/houses',
    { config: { operationId: 'listDebtHouses' }, schema: schemaFor('listDebtHouses') },
    async (req) => inOrg(ctx, req, async (db) => {
      const q = req.query;
      const words = q.q ? normalizeAddress(q.q).split(' ').filter(Boolean).slice(0, 10) : [];
      const page = await houses(db, {
        minMonths: q.minMonths ?? 1, serviceId: q.serviceId, noService: q.noService, words,
        sort: q.sort ?? 'amount', limit: q.limit ?? 50, offset: q.offset ?? 0,
      });
      return { period: (await currentSnapshot(db)).period, ...page };
    }),
  );
}
