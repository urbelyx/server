import type { FastifyInstance } from 'fastify';
import type { PoolClient } from 'pg';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import type { Principal } from '../../rights/index.ts';
import * as handover from '../service/handover.ts';
import { list, one, targets } from '../service/handover-view.ts';
import { acting, opts } from './common.ts';

type Hid = { handoverId: string };
type Step = (db: PoolClient, me: Principal, id: string) => Promise<void>;

/** Передача между службами: просьба, ответ, отзыв, решение диспетчера. */
export function handoverRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  const then = (id: string, step: Step) => async (db: PoolClient, me: Principal) => {
    await step(db, me, id);
    return one(db, me, id);
  };
  app.get<{ Querystring: { open?: boolean; taskId?: string; limit?: number; cursor?: string } }>('/handovers', opts('listHandovers'), async (req) =>
    inOrg(ctx, req, (db, me) => list(db, me, req.query)),
  );
  app.get('/handovers/services', opts('listHandoverServices'), async (req) => inOrg(ctx, req, (db) => targets(db)));
  app.post<{ Params: { taskId: string }; Body: handover.HandoverInput }>('/tasks/:taskId/handovers', opts('requestHandover'), async (req, reply) =>
    reply.code(201).send(await acting(ctx, req, `handover:${req.params.taskId}`, async (db, me) =>
      one(db, me, await handover.request(db, me, req.params.taskId, req.body)), { words: { about: { taskId: req.params.taskId }, said: req.body.reason } })),
  );
  app.post<{ Params: Hid }>('/handovers/:handoverId/accept', opts('acceptHandover'), async (req) =>
    acting(ctx, req, `handover-accept:${req.params.handoverId}`, then(req.params.handoverId, handover.accept)),
  );
  app.post<{ Params: Hid }>('/handovers/:handoverId/withdraw', opts('withdrawHandover'), async (req) =>
    acting(ctx, req, `handover-withdraw:${req.params.handoverId}`, then(req.params.handoverId, handover.withdraw)),
  );
  app.post<{ Params: Hid; Body: { reason: string } }>('/handovers/:handoverId/decline', opts('declineHandover'), async (req) =>
    acting(ctx, req, `handover-decline:${req.params.handoverId}`,
      then(req.params.handoverId, (db, me, id) => handover.decline(db, me, id, req.body.reason)), { words: { about: { handoverId: req.params.handoverId }, said: req.body.reason } }),
  );
  app.post<{ Params: Hid; Body: { serviceId: string; reason: string } }>('/handovers/:handoverId/settle', opts('settleHandover'), async (req) =>
    acting(ctx, req, `handover-settle:${req.params.handoverId}`,
      then(req.params.handoverId, (db, me, id) => handover.settle(db, me, id, req.body)), { words: { about: { handoverId: req.params.handoverId }, said: req.body.reason } }),
  );
}
