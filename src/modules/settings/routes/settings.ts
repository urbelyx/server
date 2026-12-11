import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { getOrgSettings, type OrgSettings } from '../repo/settings.ts';
import { update } from '../service/settings.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function settingsRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get('/settings', opts('getOrgSettings'), async (req) => inOrg(ctx, req, (db) => getOrgSettings(db)));
  app.patch<{ Body: Partial<OrgSettings> }>('/settings', opts('updateOrgSettings'), async (req) =>
    inOrg(ctx, req, (db, me) => update(db, me, req.body)),
  );
}
