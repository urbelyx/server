import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { schemaFor } from '../../../http/schema.ts';
import * as actions from '../service/actions.ts';
import { classify } from '../service/classify.ts';
import type { TaskStatus } from '../service/rules.ts';
import * as tasks from '../service/tasks.ts';

type Tid = { taskId: string };
type ListQuery = {
  cursor?: string;
  limit?: number;
  status?: TaskStatus;
  needsAttention?: boolean;
  escalated?: boolean;
  emergency?: boolean;
};
const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

export async function tasksRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: ListQuery }>('/tasks', opts('listTasks'), async (req) =>
    inOrg(ctx, req, (db, me) => tasks.list(db, me, { ...req.query, limit: req.query.limit ?? 50 })),
  );
  app.post<{ Body: tasks.TaskInput }>('/tasks', opts('createTask'), async (req, reply) =>
    reply.code(201).send(await inOrg(ctx, req, (db, me) => tasks.create(db, me, req.body))),
  );
  app.get<{ Params: Tid }>('/tasks/:taskId', opts('getTask'), async (req) =>
    inOrg(ctx, req, (db, me) => tasks.get(db, me, req.params.taskId)),
  );
  actionRoutes(app, ctx);
}

function actionRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.post<{ Params: Tid; Body: { assigneeId: string } }>('/tasks/:taskId/assign', opts('assignTask'), async (req) =>
    inOrg(ctx, req, (db, me) => actions.assign(db, me, req.params.taskId, req.body.assigneeId)),
  );
  app.post<{ Params: Tid }>('/tasks/:taskId/start', opts('startTask'), async (req) =>
    inOrg(ctx, req, (db, me) => actions.start(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid; Body: { note?: string } }>('/tasks/:taskId/complete', opts('completeTask'), async (req) =>
    inOrg(ctx, req, (db, me) => actions.complete(db, me, req.params.taskId, req.body?.note)),
  );
  app.post<{ Params: Tid }>('/tasks/:taskId/confirm', opts('confirmTask'), async (req) =>
    inOrg(ctx, req, (db, me) => actions.confirm(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid; Body: { reason: string } }>('/tasks/:taskId/cancel', opts('cancelTask'), async (req) =>
    inOrg(ctx, req, (db, me) => actions.cancel(db, me, req.params.taskId, req.body.reason)),
  );
  type Classify = { workTypeId: string; serviceId?: string };
  app.post<{ Params: Tid; Body: Classify }>('/tasks/:taskId/classify', opts('classifyTask'), async (req) =>
    inOrg(ctx, req, (db, me) => classify(db, me, req.params.taskId, req.body)),
  );
}
