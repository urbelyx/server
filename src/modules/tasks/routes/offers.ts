import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import type { DeclineReason } from '../repo/offers.ts';
import * as offers from '../service/offers.ts';
import { setOfferNote } from '../service/offer-note.ts';
import { mine, UnfitError } from '../service/open-tasks.ts';
import { acting, opts } from './common.ts';

type Tid = { taskId: string };

/** Предложение заявок: мои, принять, отказаться; кому предложено; сложность. */
export function offerRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get('/me/offers', opts('listMyOffers'), async (req) => inOrg(ctx, req, (db, me) => mine(db, me)));
  app.get<{ Params: Tid }>('/tasks/:taskId/offers', opts('listTaskOffers'), async (req) =>
    inOrg(ctx, req, (db, me) => offers.offersOfTask(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid; Body: { offerId: string } }>('/tasks/:taskId/offer/accept', opts('acceptTaskOffer'), async (req) => {
    try {
      return await acting(ctx, req, `offer-accept:${req.params.taskId}`, (db, me) => offers.accept(db, me, req.params.taskId, req.body.offerId));
    } catch (e) {
      // Отказ откатил транзакцию, поэтому отзыв предложения — отдельной.
      if (e instanceof UnfitError) await inOrg(ctx, req, (db, me) => offers.dropMine(db, me, req.params.taskId));
      throw e;
    }
  });
  app.post<{ Params: Tid; Body: { offerId: string; reason: DeclineReason; comment?: string } }>('/tasks/:taskId/offer/decline', opts('declineTaskOffer'), async (req) =>
    acting(ctx, req, `offer-decline:${req.params.taskId}`, (db, me) => offers.decline(db, me, req.params.taskId, req.body),
      { again: { now: mine }, words: { about: { taskId: req.params.taskId, offerId: req.body.offerId }, said: req.body.comment } }),
  );
  app.put<{ Params: Tid; Body: { note: string | null } }>('/tasks/:taskId/offer-note', opts('setTaskOfferNote'), async (req) =>
    acting(ctx, req, `offer-note:${req.params.taskId}`, (db, me) => setOfferNote(db, me, req.params.taskId, req.body.note),
      { words: { about: { taskId: req.params.taskId }, description: req.body.note } }),
  );
  app.put<{ Params: Tid; Body: { complexity: number | null } }>('/tasks/:taskId/complexity', opts('setTaskComplexity'), async (req) =>
    acting(ctx, req, `complexity:${req.params.taskId}`, (db, me) => offers.complexity(db, me, req.params.taskId, req.body.complexity)),
  );
}
