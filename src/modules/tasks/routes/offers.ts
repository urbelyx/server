import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import type { DeclineReason } from '../repo/offers.ts';
import * as offers from '../service/offers.ts';
import { acting, opts } from './common.ts';

type Tid = { taskId: string };

/** Предложение заявок: мои, принять, отказаться; кому предложено; сложность. */
export function offerRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get('/me/offers', opts('listMyOffers'), async (req) => inOrg(ctx, req, (db, me) => offers.mine(db, me)));
  app.get<{ Params: Tid }>('/tasks/:taskId/offers', opts('listTaskOffers'), async (req) =>
    inOrg(ctx, req, (db, me) => offers.offersOfTask(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid }>('/tasks/:taskId/offer/accept', opts('acceptTaskOffer'), async (req) =>
    acting(ctx, req, `offer-accept:${req.params.taskId}`, (db, me) => offers.accept(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid; Body: { reason: DeclineReason; comment?: string } }>('/tasks/:taskId/offer/decline', opts('declineTaskOffer'), async (req) =>
    acting(ctx, req, `offer-decline:${req.params.taskId}`, (db, me) =>
      offers.decline(db, me, req.params.taskId, req.body.reason, req.body.comment)),
  );
  app.put<{ Params: Tid; Body: { complexity: number | null } }>('/tasks/:taskId/complexity', opts('setTaskComplexity'), async (req) =>
    acting(ctx, req, `complexity:${req.params.taskId}`, (db, me) => offers.complexity(db, me, req.params.taskId, req.body.complexity)),
  );
}
