import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { ServiceFields } from '../repo/services.ts';
import * as duty from '../service/duty.ts';
import * as dutyPlan from '../service/duty-plan.ts';
import { absenceRoutes } from './absences.ts';
import { delegationRoutes } from './delegations.ts';
import { standInRoutes } from './stand-ins.ts';
import * as services from '../service/services.ts';

type Sid = { serviceId: string };
const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function servicesRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get('/services', opts('listServices'), async (req) => ({
    items: await inOrg(ctx, req, (db, me) => services.list(db, me)),
  }));
  app.post<{ Body: ServiceFields }>('/services', opts('createService'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => services.create(db, me, req.body))),
  );
  app.get<{ Params: Sid }>('/services/:serviceId', opts('getService'), async (req) =>
    inOrg(ctx, req, (db, me) => services.getVisible(db, me, req.params.serviceId)),
  );
  app.patch<{ Params: Sid; Body: ServiceFields }>('/services/:serviceId', opts('updateService'), async (req) =>
    inOrg(ctx, req, (db, me) => services.update(db, me, req.params.serviceId, req.body)),
  );
  dutyRoutes(app, ctx);
  planRoutes(app, ctx);
  absenceRoutes(app, ctx);
  standInRoutes(app, ctx);
  delegationRoutes(app, ctx);
}

function dutyRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get<{ Params: Sid; Querystring: { from?: string; to?: string } }>(
    '/services/:serviceId/duty',
    opts('listDutyShifts'),
    async (req) => ({
      items: await inOrg(ctx, req, (db, me) => duty.list(db, me, req.params.serviceId, req.query.from, req.query.to)),
    }),
  );
  app.post<{ Params: Sid; Body: duty.ShiftInput }>('/services/:serviceId/duty', opts('createDutyShift'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => duty.create(db, me, req.params.serviceId, req.body))),
  );
  app.get<{ Params: Sid }>('/services/:serviceId/duty/now', opts('getDutyNow'), async (req) => ({
    items: await inOrg(ctx, req, (db, me) => duty.now(db, me, req.params.serviceId)),
  }));
  app.delete<{ Params: Sid & { shiftId: string } }>(
    '/services/:serviceId/duty/:shiftId',
    opts('deleteDutyShift'),
    async (req, reply) => {
      await inOrg(ctx, req, (db, me) => duty.remove(db, me, req.params.serviceId, req.params.shiftId));
      return reply.code(204).send();
    },
  );
}

function planRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.post<{ Params: Sid; Body: Parameters<typeof dutyPlan.plan>[3] }>('/services/:serviceId/duty/plan', opts('planDutyShifts'), async (req) =>
    inOrg(ctx, req, (db, me) => dutyPlan.plan(db, me, req.params.serviceId, req.body)),
  );
  app.post<{ Params: Sid; Body: Parameters<typeof dutyPlan.removeAhead>[3] }>('/services/:serviceId/duty/plan/remove', opts('removeDutyShifts'), async (req) =>
    inOrg(ctx, req, (db, me) => dutyPlan.removeAhead(db, me, req.params.serviceId, req.body)),
  );
}
