import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { LinkInput } from '../repo/links.ts';
import { listOutages } from '../repo/outages.ts';
import { getSettings, type MeteringSettings } from '../repo/settings.ts';
import { decideDay, listDays } from '../service/days.ts';
import { linkMeter, linkSuggestions, listMeters, unlinkMeter } from '../service/meters.ts';
import { updateSettings } from '../service/settings.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Id = { id: string };

/** Учёт по приборам для людей. Права — по договору (metering.view, metering.manage). */
export async function meteringRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: { houseId?: string; linked?: boolean } }>('/metering/meters', opts('listMeters'), async (req) =>
    inOrg(ctx, req, (db) => listMeters(db, req.query)),
  );
  app.put<{ Params: Id; Body: { houseId: string; input: LinkInput; from: string } }>('/metering/meters/:id/link', opts('linkMeter'),
    async (req) => inOrg(ctx, req, (db, me) => linkMeter(db, me, req.params.id, req.body)));
  app.post<{ Params: Id; Body: { to: string; reason: string } }>('/metering/meters/:id/unlink', opts('unlinkMeter'),
    async (req) => inOrg(ctx, req, (db, me) => unlinkMeter(db, me, req.params.id, req.body)));
  app.get('/metering/link-suggestions', opts('listMeterLinkSuggestions'), async (req) => inOrg(ctx, req, (db) => linkSuggestions(db)));
  app.get<{ Params: Id; Querystring: { from: string; to: string } }>('/metering/meters/:id/days', opts('listMeterDays'),
    async (req) => inOrg(ctx, req, (db) => listDays(db, req.params.id, req.query.from, req.query.to)));
  app.post<{ Params: Id; Body: Parameters<typeof decideDay>[3] }>('/metering/days/:id/decision', opts('decideMeterDay'),
    async (req) => inOrg(ctx, req, (db, me) => decideDay(db, me, req.params.id, req.body)));
  app.get<{ Querystring: { open?: boolean } }>('/metering/outages', opts('listMeterOutages'), async (req) =>
    inOrg(ctx, req, async (db) => ({ items: await listOutages(db, req.query.open) })),
  );
  app.get('/metering/settings', opts('getMeteringSettings'), async (req) => inOrg(ctx, req, (db) => getSettings(db)));
  app.patch<{ Body: Partial<MeteringSettings> }>('/metering/settings', opts('updateMeteringSettings'), async (req) =>
    inOrg(ctx, req, (db, me) => updateSettings(db, me, req.body)),
  );
}
