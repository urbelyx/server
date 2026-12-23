import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { responsible } from '../service/responsible.ts';
import * as standIns from '../service/stand-ins.ts';

type Sid = { serviceId: string };
const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export function standInRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get<{ Params: Sid }>('/services/:serviceId/stand-ins', opts('listStandIns'), async (req) =>
    inOrg(ctx, req, (db, me) => standIns.list(db, me, req.params.serviceId)),
  );
  app.post<{ Params: Sid; Body: standIns.StandInInput }>('/services/:serviceId/stand-ins', opts('createStandIn'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => standIns.create(db, me, req.params.serviceId, req.body))),
  );
  app.post<{ Params: Sid & { standInId: string }; Body: { reason: string } }>(
    '/services/:serviceId/stand-ins/:standInId/end', opts('endStandIn'), async (req) =>
      inOrg(ctx, req, (db, me) => standIns.end(db, me, req.params.serviceId, req.params.standInId, req.body.reason)),
  );
  app.get<{ Params: Sid }>('/services/:serviceId/deputy-order', opts('getDeputyOrder'), async (req) =>
    inOrg(ctx, req, (db, me) => standIns.order(db, me, req.params.serviceId)),
  );
  app.put<{ Params: Sid; Body: { personIds: string[]; reason: string } }>('/services/:serviceId/deputy-order', opts('setDeputyOrder'), async (req) =>
    inOrg(ctx, req, (db, me) => standIns.setOrder(db, me, req.params.serviceId, req.body.personIds, req.body.reason)),
  );
  app.get<{ Params: Sid }>('/services/:serviceId/responsible', opts('getResponsible'), async (req) =>
    inOrg(ctx, req, (db, me) => responsible(db, me, req.params.serviceId)),
  );
}
