import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { listKinds } from '../repo/kinds.ts';

/** Справочник видов. Сами опасности — в сигналах и в карточке заявки (modules/signals). */
export async function dangersRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  const opts = { config: { operationId: 'listDangerKinds' }, schema: schemaFor('listDangerKinds') };
  app.get('/danger-kinds', opts, async (req) => inOrg(ctx, req, async (db) => ({ items: await listKinds(db) })));
}
