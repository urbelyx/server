import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { PoolClient } from 'pg';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { Principal } from '../../rights/index.ts';
import type { OutageFull } from '../repo/outages.ts';
import type { OutageQuery } from '../repo/list.ts';
import * as actions from '../service/actions.ts';
import { OutageExists } from '../service/duplicates.ts';
import { linkTasks } from '../service/links.ts';
import type { PlaceInput } from '../service/places.ts';
import * as read from '../service/read.ts';
import { addPlaces, register, update, type OutageInput } from '../service/register.ts';
import { viewsOf } from '../service/view.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Oid = { outageId: string };

export async function outagesRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  /** Действие над записью. Повтор — 409 с самими записями: панель предложит дополнить существующую. */
  const change = async (req: FastifyRequest, reply: FastifyReply, code: number, fn: (db: PoolClient, me: Principal) => Promise<OutageFull>) => {
    try {
      const view = await inOrg(ctx, req, async (db, me) => (await viewsOf(db, me, [await fn(db, me)]))[0]);
      return await reply.code(code).send(view);
    } catch (e) {
      if (!(e instanceof OutageExists)) throw e;
      const existing = await inOrg(ctx, req, (db, me) => viewsOf(db, me, e.existing));
      return reply.code(409).send({ code: e.code, message: e.message, requestId: req.id, existing });
    }
  };
  app.get<{ Querystring: OutageQuery }>('/outages', opts('listOutages'), async (req) => inOrg(ctx, req, (db, me) => read.list(db, me, req.query)));
  app.post<{ Body: OutageInput }>('/outages', opts('registerOutage'), async (req, reply) =>
    change(req, reply, 201, (db, me) => register(db, me, req.body)));
  app.get<{ Params: Oid }>('/outages/:outageId', opts('getOutage'), async (req) => inOrg(ctx, req, (db, me) => read.get(db, me, req.params.outageId)));
  app.patch<{ Params: Oid; Body: Partial<OutageInput> }>('/outages/:outageId', opts('updateOutage'), async (req, reply) =>
    change(req, reply, 200, (db, me) => update(db, me, req.params.outageId, req.body)));
  app.post<{ Params: Oid; Body: { places: PlaceInput[]; expectedVersion?: number } }>('/outages/:outageId/places', opts('addOutagePlaces'), async (req, reply) =>
    change(req, reply, 200, (db, me) => addPlaces(db, me, req.params.outageId, req.body)));
  app.post<{ Params: Oid; Body: { expectedVersion?: number } }>('/outages/:outageId/confirm', opts('confirmOutage'), async (req, reply) =>
    change(req, reply, 200, (db, me) => actions.confirm(db, me, req.params.outageId, req.body)));
  app.post<{ Params: Oid; Body: actions.TermsInput }>('/outages/:outageId/terms', opts('changeOutageTerms'), async (req, reply) =>
    change(req, reply, 200, (db, me) => actions.changeTerms(db, me, req.params.outageId, req.body)));
  app.post<{ Params: Oid; Body: actions.RestoreInput }>('/outages/:outageId/restore', opts('restoreOutage'), async (req, reply) =>
    change(req, reply, 200, (db, me) => actions.restore(db, me, req.params.outageId, req.body)));
  app.post<{ Params: Oid; Body: { reason: string; expectedVersion?: number } }>('/outages/:outageId/cancel', opts('cancelOutage'), async (req, reply) =>
    change(req, reply, 200, (db, me) => actions.cancel(db, me, req.params.outageId, req.body)));
  app.get<{ Params: Oid }>('/outages/:outageId/history', opts('getOutageHistory'), async (req) =>
    inOrg(ctx, req, (db, me) => read.history(db, me, req.params.outageId)));
  app.post<{ Params: Oid; Body: { taskIds: string[]; note?: string; expectedVersion?: number } }>('/outages/:outageId/tasks', opts('linkOutageTasks'), async (req) =>
    inOrg(ctx, req, (db, me) => linkTasks(db, me, req.params.outageId, req.body.taskIds, req.body.note, req.body.expectedVersion)));
}
