import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import { candidates, jobs } from '../repo/power.ts';
import { entered, issue, type PowerJobInput } from '../service/power.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Page = { limit?: number; offset?: number };

export function powerRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get<{ Querystring: { kind: 'cutoff' | 'restore'; serviceId?: string } & Page }>('/power/candidates', opts('listPowerCandidates'), async (req) =>
    inOrg(ctx, req, (db) => candidates(db, { ...req.query, limit: req.query.limit ?? 50, offset: req.query.offset ?? 0 })),
  );
  app.get<{ Querystring: { state?: 'open' | 'reported' | 'entered' | 'all' } & Page }>('/power/jobs', opts('listPowerJobs'), async (req) =>
    inOrg(ctx, req, (db) => jobs(db, { state: req.query.state ?? 'all', limit: req.query.limit ?? 50, offset: req.query.offset ?? 0 })),
  );
  app.post<{ Body: PowerJobInput }>('/power/jobs', opts('createPowerJob'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => issue(db, me, req.body))),
  );
  app.post<{ Params: { taskId: string } }>('/power/jobs/:taskId/entered', opts('markPowerJobEntered'), async (req) =>
    inOrg(ctx, req, (db, me) => entered(db, me, req.params.taskId)),
  );
}
