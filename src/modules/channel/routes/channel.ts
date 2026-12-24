import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { HttpError, notFound } from '../../../http/errors.ts';
import { schemaFor } from '../../../http/schema.ts';
import { settle } from '../repo/outbox.ts';
import { acceptAnswer, takeRequests, type AiAnswer } from '../service/assist.ts';
import { pollOutbox } from '../service/outbox.ts';
import { acceptEvent, type ChannelEvent } from '../service/process.ts';
import { replyToResident } from '../service/reply.ts';
import { testStaffMessenger } from '../service/staff-test.ts';
import { saveBotSeen } from '../../integration/index.ts';
import { acting } from '../../tasks/index.ts';
import { accountLinkRoutes } from './account-links.ts';
import { houseChatRoutes } from './house-chats.ts';
import { talkRoutes } from './talk.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Result = { ok: boolean; error?: string | null; retry?: boolean };

/**
 * Форму события проверил договор. Дальше помешать могут только настройки или данные организации, и терять из-за них обращение нельзя:
 * на 400 бот выбрасывает событие, на 500 — приносит его снова, пока причину не устранят.
 */
const comeAgain = (e: unknown): never => {
  throw e instanceof HttpError ? Object.assign(new Error(e.message), { code: e.code, stack: e.stack }) : e;
};

/** Канал жителей: события от бота мессенджера и очередь ответов (только ключ с правом channel.exchange). */
export async function channelRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  await accountLinkRoutes(app, ctx);
  await houseChatRoutes(app, ctx);
  await talkRoutes(app, ctx);
  app.post<{ Body: ChannelEvent }>('/channel/events', opts('channelEvent'), async (req, reply) => {
    const out = await inOrg(ctx, req, (db, me) => acceptEvent(db, me.orgId, me.userId, req.body).catch(comeAgain));
    return reply.code(202).send(out);
  });
  app.get<{ Querystring: { wait?: number; limit?: number; silent?: boolean } }>('/channel/outbox', opts('channelOutbox'), async (req) => {
    const me = req.principal!;
    if (!ctx.pool) throw new Error('База не подключена');
    await inOrg(ctx, req, (db) => saveBotSeen(db, me.orgId, !(req.query.silent ?? false)));
    const items = await pollOutbox(ctx.pool, me.orgId, me.userId, req.query.wait ?? 0, req.query.limit ?? 20, () => req.raw.socket.destroyed);
    return { items };
  });
  app.post<{ Params: { messageId: string }; Body: Result }>('/channel/outbox/:messageId/result', opts('channelOutboxResult'), async (req, reply) => {
    const b = req.body;
    const done = await inOrg(ctx, req, (db) => settle(db, req.params.messageId, b.ok, b.error ?? null, b.retry ?? false));
    if (!done) throw notFound();
    return reply.code(204).send();
  });
  // Помощник (ИИ): забирает обезличенные тексты и возвращает ярлыки (только ключ с правом ai.understand).
  app.get<{ Querystring: { wait?: number; limit?: number } }>('/ai/requests', opts('takeAiRequests'), async (req) => {
    const me = req.principal!;
    if (!ctx.pool) throw new Error('База не подключена');
    return { items: await takeRequests(ctx.pool, me.orgId, req.query.wait ?? 0, req.query.limit ?? 5) };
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
