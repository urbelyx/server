import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { notFound } from '../../../http/errors.ts';
import { callerOf } from '../../../http/long-poll.ts';
import { schemaFor } from '../../../http/schema.ts';
import { settle } from '../repo/outbox.ts';
import { receive } from '../service/incoming.ts';
import { aiStatus } from '../service/ai-status.ts';
import { tasksForAssistant } from '../service/task-hints.ts';
import { acceptAnswer, takeRequests, type AiAnswer } from '../service/assist.ts';
import { pollOutbox } from '../service/outbox.ts';
import { replyToResident } from '../service/reply.ts';
import { testStaffMessenger } from '../service/staff-test.ts';
import { memo } from '../service/unparsed.ts';
import { saveBotSeen } from '../../integration/index.ts';
import { acting } from '../../tasks/index.ts';
import { accountLinkRoutes } from './account-links.ts';
import { houseChatRoutes } from './house-chats.ts';
import { talkRoutes } from './talk.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Result = { ok: boolean; error?: string | null; retry?: boolean };

/** Канал жителей: события от бота мессенджера и очередь ответов (только ключ с правом channel.exchange). */
export async function channelRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  await accountLinkRoutes(app, ctx);
  await houseChatRoutes(app, ctx);
  await talkRoutes(app, ctx);
  // Незнакомая ядру форма — тоже слова жителя: её не отвергаем, а записываем и отдаём человеку (service/incoming.ts).
  app.post<{ Body: unknown }>('/channel/events', { ...opts('channelEvent'), attachValidation: true }, async (req, reply) => {
    if (!ctx.pool) throw new Error('База не подключена');
    return reply.code(202).send(await receive(ctx.pool, req.principal!.orgId, req.principal!.userId, req.body));
  });
  app.get('/channel/memo', opts('channelMemo'), async (req) => inOrg(ctx, req, (db) => memo(db)));
  app.get<{ Querystring: { wait?: number; limit?: number; silent?: boolean } }>('/channel/outbox', opts('channelOutbox'), async (req) => {
    const me = req.principal!;
    if (!ctx.pool) throw new Error('База не подключена');
    await inOrg(ctx, req, (db) => saveBotSeen(db, me.orgId, !(req.query.silent ?? false)));
    const items = await pollOutbox(ctx.pool, me.orgId, me.userId, req.query.wait ?? 0, req.query.limit ?? 20, callerOf(ctx, req));
    return { items };
  });
  app.post<{ Params: { messageId: string }; Body: Result }>('/channel/outbox/:messageId/result', opts('channelOutboxResult'), async (req, reply) => {
    const b = req.body;
    const done = await inOrg(ctx, req, (db) => settle(db, req.params.messageId, b.ok, b.error ?? null, b.retry ?? false));
    if (!done) throw notFound();
    return reply.code(204).send();
  });
  app.get<{ Querystring: { after?: number; limit?: number } }>('/ai/tasks', opts('listTasksForAssistant'), async (req) =>
    inOrg(ctx, req, (db) => tasksForAssistant(db, req.query.after ?? 0, req.query.limit ?? 10)));
  app.get('/ai/status', opts('getAiStatus'), async (req) => inOrg(ctx, req, (db) => aiStatus(db)));
  // Помощник (ИИ): забирает обезличенные тексты и возвращает ярлыки (только ключ с правом ai.understand).
  app.get<{ Querystring: { wait?: number; limit?: number } }>('/ai/requests', opts('takeAiRequests'), async (req) => {
    const me = req.principal!;
    if (!ctx.pool) throw new Error('База не подключена');
    return { items: await takeRequests(ctx.pool, me.orgId, req.query.wait ?? 0, req.query.limit ?? 5, callerOf(ctx, req)) };
  });
  app.post<{ Params: { requestId: string }; Body: AiAnswer }>('/ai/requests/:requestId/answer', opts('answerAiRequest'), async (req) =>
    inOrg(ctx, req, (db) => acceptAnswer(db, req.params.requestId, req.body)),
  );
  app.post<{ Params: { taskId: string }; Body: { text: string } }>('/tasks/:taskId/resident-reply', opts('replyToResident'), async (req, reply) => {
    const out = await acting(ctx, req, `resident-reply:${req.params.taskId}`, (db, me) => replyToResident(db, me, req.params.taskId, req.body.text));
    return reply.code(202).send(out);
  });
  app.post<{ Params: { personId: string; channel: 'max' } }>('/people/:personId/messenger/:channel/test', opts('testPersonMessenger'), async (req, reply) =>
    reply.code(202).send(await inOrg(ctx, req, (db, me) => testStaffMessenger(db, me, req.params.personId, req.params.channel))),
  );
}
