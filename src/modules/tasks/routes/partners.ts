import type { FastifyInstance } from 'fastify';
import type { ModuleContext } from '../../../http/context.ts';
import { endWork, type PartnerWorkEnd } from '../service/partner-work.ts';
import { refer, type ReferralInput } from '../service/referral.ts';
import { acting, opts } from './common.ts';

type Tid = { taskId: string };

/** Другая организация: дать контакты, передать обращение или отдать работу по нашей заявке. */
export function partnerRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.post<{ Params: Tid; Body: ReferralInput }>('/tasks/:taskId/referral', opts('referTask'), async (req) =>
    acting(ctx, req, `referral:${req.params.taskId}`, (db, me) => refer(db, me, req.params.taskId, req.body),
      { words: { about: { taskId: req.params.taskId }, said: req.body.note, closing: true } }),
  );
  app.post<{ Params: Tid; Body: PartnerWorkEnd }>('/tasks/:taskId/partner-work/end', opts('endPartnerWork'), async (req) =>
    acting(ctx, req, `partner-work-end:${req.params.taskId}`, (db, me) => endWork(db, me, req.params.taskId, req.body),
      { words: { about: { taskId: req.params.taskId }, said: req.body.note } }),
  );
}
