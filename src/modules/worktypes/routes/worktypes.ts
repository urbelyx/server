import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { WorkTypeFields } from '../repo/worktypes.ts';
import * as worktypes from '../service/worktypes.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function workTypesRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get('/work-types', opts('listWorkTypes'), async (req) => ({
    items: await inOrg(ctx, req, (db) => worktypes.list(db)),
  }));
  app.post<{ Body: WorkTypeFields }>('/work-types', opts('createWorkType'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => worktypes.create(db, me, req.body))),
  );
  app.patch<{ Params: { workTypeId: string }; Body: WorkTypeFields }>(
    '/work-types/:workTypeId',
    opts('updateWorkType'),
    async (req) => inOrg(ctx, req, (db, me) => worktypes.update(db, me, req.params.workTypeId, req.body)),
  );
}
