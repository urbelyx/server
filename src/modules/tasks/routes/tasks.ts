import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import * as actions from '../service/actions.ts';
import { finish } from '../service/finish.ts';
import type { FieldResult } from '../service/field-rules.ts';
import { classify } from '../service/classify.ts';
import { edit, type EditInput } from '../service/edit.ts';
import * as tasks from '../service/tasks.ts';
import { acting, opts } from './common.ts';
import { flowRoutes } from './flow.ts';
import { handoverRoutes } from './handovers.ts';
import { offerRoutes } from './offers.ts';
import { partnerRoutes } from './partners.ts';
import { photoRoutes } from './photos.ts';
import { reportRoutes } from './reports.ts';
import { splitRoutes } from './split.ts';
import { suggestionRoutes } from './suggestions.ts';

type Tid = { taskId: string };
type V = { expectedVersion?: number };

export async function tasksRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: tasks.ListInput }>('/tasks', opts('listTasks'), async (req) =>
    inOrg(ctx, req, (db, me) => tasks.list(db, me, { ...req.query, limit: req.query.limit ?? 50 })),
  );
  app.post<{ Body: tasks.TaskInput }>('/tasks', opts('createTask'), async (req, reply) =>
    reply.code(201).send(await acting(ctx, req, 'createTask', (db, me) => tasks.create(db, me, req.body))),
  );
  app.get<{ Params: Tid }>('/tasks/:taskId', opts('getTask'), async (req) =>
    inOrg(ctx, req, (db, me) => tasks.get(db, me, req.params.taskId)),
  );
  app.patch<{ Params: Tid; Body: EditInput }>('/tasks/:taskId', opts('updateTask'), async (req) =>
    acting(ctx, req, `edit:${req.params.taskId}`, (db, me) => edit(db, me, req.params.taskId, req.body),
      { words: { about: { taskId: req.params.taskId }, description: req.body.description } }),
  );
  actionRoutes(app, ctx);
  flowRoutes(app, ctx);
  partnerRoutes(app, ctx);
  handoverRoutes(app, ctx);
  offerRoutes(app, ctx);
  photoRoutes(app, ctx);
  reportRoutes(app, ctx);
  splitRoutes(app, ctx);
  suggestionRoutes(app, ctx);
}

function actionRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  const op = (name: string, id: string) => `${name}:${id}`;
  app.post<{ Params: Tid; Body: { assigneeId: string } & V }>('/tasks/:taskId/assign', opts('assignTask'), async (req) =>
    acting(ctx, req, op('assign', req.params.taskId), (db, me) =>
      actions.assign(db, me, req.params.taskId, req.body.assigneeId, req.body.expectedVersion)),
  );
  app.post<{ Params: Tid; Body?: V }>('/tasks/:taskId/start', opts('startTask'), async (req) =>
    acting(ctx, req, op('start', req.params.taskId), (db, me) => actions.start(db, me, req.params.taskId, req.body?.expectedVersion)),
  );
  app.post<{ Params: Tid; Body: { note?: string; fieldResult?: FieldResult } & V }>('/tasks/:taskId/complete', opts('completeTask'), async (req) =>
    acting(ctx, req, op('complete', req.params.taskId), (db, me) =>
      finish(db, me, req.params.taskId, req.body ?? {}), { words: { about: { taskId: req.params.taskId }, said: req.body?.note } }),
  );
  app.post<{ Params: Tid; Body?: V }>('/tasks/:taskId/confirm', opts('confirmTask'), async (req) =>
    acting(ctx, req, op('confirm', req.params.taskId), (db, me) => actions.confirm(db, me, req.params.taskId, req.body?.expectedVersion)),
  );
  app.post<{ Params: Tid; Body: { reason: string } & V }>('/tasks/:taskId/cancel', opts('cancelTask'), async (req) =>
    acting(ctx, req, op('cancel', req.params.taskId), (db, me) =>
      actions.cancel(db, me, req.params.taskId, req.body.reason, req.body.expectedVersion),
      { words: { about: { taskId: req.params.taskId }, said: req.body.reason, closing: true } }),
  );
  type Classify = { workTypeId: string; serviceId?: string } & V;
  app.post<{ Params: Tid; Body: Classify }>('/tasks/:taskId/classify', opts('classifyTask'), async (req) =>
    acting(ctx, req, op('classify', req.params.taskId), (db, me) => classify(db, me, req.params.taskId, req.body)),
  );
}
