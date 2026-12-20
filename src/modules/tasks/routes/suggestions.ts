import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import * as suggestions from '../service/suggestions.ts';
import { opts } from './common.ts';

/** Подсказки помощника (договор 0.24.0). */
export function suggestionRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get('/ai/suggestions', opts('listAiSuggestions'), async (req) => inOrg(ctx, req, (db, me) => suggestions.listOpen(db, me)));
  app.post<{ Body: { taskId: string; workTypeId: string; reason?: string } }>('/ai/suggestions', opts('proposeAiSuggestion'), async (req) =>
    inOrg(ctx, req, (db, me) => suggestions.propose(db, me, req.body)),
  );
  app.get<{ Params: { taskId: string } }>('/tasks/:taskId/ai-suggestions', opts('listTaskAiSuggestions'), async (req) =>
    inOrg(ctx, req, (db, me) => suggestions.listOpen(db, me, req.params.taskId)),
  );
  app.post<{ Params: { suggestionId: string }; Body: { decision: 'accept' | 'reject' } }>(
    '/ai/suggestions/:suggestionId/decision', opts('decideAiSuggestion'), async (req) =>
      inOrg(ctx, req, (db, me) => suggestions.decide(db, me, req.params.suggestionId, req.body.decision)),
  );
}
