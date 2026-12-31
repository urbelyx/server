import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from '../../../http/context.ts';
import { split, type SplitInput } from '../service/split.ts';
import { acting, opts } from './common.ts';

/** Отделить вторую неисправность обращения в свою заявку. */
export function splitRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.post<{ Params: { taskId: string }; Body: SplitInput }>('/tasks/:taskId/split', opts('splitTask'), async (req, reply) =>
    reply.code(201).send(await acting(ctx, req, `split:${req.params.taskId}`, (db, me) => split(db, me, req.params.taskId, req.body),
      { words: { about: { taskId: req.params.taskId }, said: req.body.description } })),
  );
}
