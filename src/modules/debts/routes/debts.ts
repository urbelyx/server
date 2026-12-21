import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { notFound } from '../../../http/errors.ts';
import { schemaFor } from '../../../http/schema.ts';
import { powerRoutes } from './power.ts';
import { normalizeAddress } from '../../houses/index.ts';
import { byMonths, byService, currentSnapshot, houses, premiseCard, premises, totals, type HouseQuery, type PremiseQuery } from '../repo/debts.ts';

interface SummaryQuery { minMonths?: number }
type HousesQuery = Partial<Omit<HouseQuery, 'words'>> & { q?: string };
type PremisesQuery = Partial<Omit<PremiseQuery, 'words' | 'premise' | 'powerOff'>> & { q?: string; power?: 'off' };

const words = (text: string) => normalizeAddress(text).split(' ').filter(Boolean).slice(0, 10);

/** «ленина 5 кв 12» → слова адреса и квартира. */
export function splitPremise(q: string | undefined): { words: string[]; premise?: string } {
  if (!q) return { words: [] };
  const m = /(?:^|\s)кв\.?\s*([0-9а-яa-z/-]+)\s*$/iu.exec(q);
  return m ? { words: words(q.slice(0, m.index)), premise: m[1] } : { words: words(q) };
}

export async function debtsRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  powerRoutes(app, ctx);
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
      const page = await houses(db, {
        minMonths: q.minMonths ?? 1, serviceId: q.serviceId, noService: q.noService, words: q.q ? words(q.q) : [],
        sort: q.sort ?? 'amount', limit: q.limit ?? 50, offset: q.offset ?? 0,
      });
      return { period: (await currentSnapshot(db)).period, ...page };
    }),
  );

  app.get<{ Querystring: PremisesQuery }>(
    '/debts/premises',
    { config: { operationId: 'listDebtPremises' }, schema: schemaFor('listDebtPremises') },
    async (req) => inOrg(ctx, req, async (db) => {
      const q = req.query;
      const page = await premises(db, {
        minMonths: q.minMonths ?? 1, houseId: q.houseId, serviceId: q.serviceId, ...splitPremise(q.q),
        powerOff: q.power === 'off', newDays: q.newDays, sort: q.sort ?? 'amount', limit: q.limit ?? 50, offset: q.offset ?? 0,
      });
      return { period: (await currentSnapshot(db)).period, ...page };
    }),
  );

  app.get<{ Params: { premiseId: string } }>(
    '/debts/premises/:premiseId',
    { config: { operationId: 'getDebtPremise' }, schema: schemaFor('getDebtPremise') },
    async (req) => inOrg(ctx, req, async (db) => {
      const card = await premiseCard(db, req.params.premiseId);
      if (!card) throw notFound();
      return card;
    }),
  );
}
