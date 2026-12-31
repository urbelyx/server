import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { callerOf } from '../../../http/long-poll.ts';
import { schemaFor } from '../../../http/schema.ts';
import { addCall, setServiceBalance, type BudgetChange } from '../repo/ai-budget.ts';
import { changeBudget } from '../service/ai-budget.ts';
import { aiStatus } from '../service/ai-status.ts';
import { acceptAnswer, takeRequests, type AiAnswer } from '../service/assist.ts';
import { tasksForAssistant } from '../service/task-hints.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Usage = { ok: boolean; error?: string; inputTokens?: number; outputTokens?: number };

/** Помощник (ИИ): забирает обезличенные тексты и возвращает ярлыки (только его ключ); состояние и расход — администратору. */
export async function aiRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: { wait?: number; limit?: number } }>('/ai/requests', opts('takeAiRequests'), async (req) => {
    const me = req.principal!;
    if (!ctx.pool) throw new Error('База не подключена');
    return { items: await takeRequests(ctx.pool, me.orgId, req.query.wait ?? 0, req.query.limit ?? 5, callerOf(ctx, req)) };
  });
  app.post<{ Params: { requestId: string }; Body: AiAnswer }>('/ai/requests/:requestId/answer', opts('answerAiRequest'), async (req) =>
    inOrg(ctx, req, (db, me) => acceptAnswer(db, me.orgId, req.params.requestId, req.body)));
  app.get<{ Querystring: { after?: number; limit?: number } }>('/ai/tasks', opts('listTasksForAssistant'), async (req) =>
    inOrg(ctx, req, (db) => tasksForAssistant(db, req.query.after ?? 0, req.query.limit ?? 10)));
  app.post<{ Body: Usage }>('/ai/usage', opts('reportAiUsage'), async (req, reply) => {
    const u = req.body;
    await inOrg(ctx, req, (db, me) => addCall(db, me.orgId, { ...u, purpose: 'task', error: u.ok ? null : (u.error ?? 'failed') }));
    return reply.code(204).send();
  });
  app.post<{ Body: { tokens: number } }>('/ai/balance', opts('reportAiBalance'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => setServiceBalance(db, me.orgId, req.body.tokens));
    return reply.code(204).send();
  });
  app.get('/ai/status', opts('getAiStatus'), async (req) => inOrg(ctx, req, (db) => aiStatus(db)));
  app.patch<{ Body: BudgetChange }>('/ai/budget', opts('updateAiBudget'), async (req) =>
    inOrg(ctx, req, async (db, me) => {
      await changeBudget(db, me, req.body);
      return aiStatus(db);
    }));
}
