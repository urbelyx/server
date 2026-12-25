import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import * as delegations from '../service/delegations.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export function delegationRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get<{ Querystring: { personId?: string; serviceId?: string; kind?: string } }>('/delegations', opts('listDelegations'), async (req) =>
    inOrg(ctx, req, (db, me) => delegations.list(db, me, req.query)),
  );
  app.post<{ Body: delegations.DelegationInput }>('/delegations', opts('createDelegation'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => delegations.create(db, me, req.body))),
  );
  app.post<{ Params: { delegationId: string }; Body: { reason: string } }>('/delegations/:delegationId/end', opts('endDelegation'), async (req) =>
    inOrg(ctx, req, (db, me) => delegations.end(db, me, req.params.delegationId, req.body.reason)),
  );
}
