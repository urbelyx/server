import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { callerOf } from '../../../http/long-poll.ts';
import { schemaFor } from '../../../http/schema.ts';
import type { ChatState } from '../repo/house-chats.ts';
import { answerBatch, takeBatches, type BatchAnswer } from '../service/house-chat/batches.ts';
import { chatList, houseChats, updateChat } from '../service/house-chat/manage.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });

/** Домовые чаты: привязка к дому, темы в карточке дома, пачки для помощника (ИИ). */
export async function houseChatRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  app.get<{ Querystring: { state?: ChatState } }>('/house-chats', opts('listHouseChats'), async (req) => inOrg(ctx, req, (db) => chatList(db, req.query.state)));
  app.put<{ Params: { houseChatId: string }; Body: { houseId: string | null; hidden?: boolean } }>('/house-chats/:houseChatId', opts('updateHouseChat'), async (req) =>
    inOrg(ctx, req, (db, me) => updateChat(db, me, req.params.houseChatId, req.body)),
  );
  app.get<{ Params: { houseId: string } }>('/houses/:houseId/chats', opts('listChatsOfHouse'), async (req) =>
    inOrg(ctx, req, (db, me) => houseChats(db, me, req.params.houseId)),
  );
  app.get<{ Querystring: { wait?: number; limit?: number } }>('/ai/house-batches', opts('takeHouseChatBatches'), async (req) => {
    if (!ctx.pool) throw new Error('База не подключена');
    return { items: await takeBatches(ctx.pool, req.principal!.orgId, req.query.wait ?? 0, req.query.limit ?? 1, callerOf(ctx, req)) };
  });
  app.post<{ Params: { batchId: string }; Body: BatchAnswer }>('/ai/house-batches/:batchId/answer', opts('answerHouseChatBatch'), async (req) =>
    inOrg(ctx, req, (db, me) => answerBatch(db, me.orgId, me.userId, req.params.batchId, req.body)),
  );
}
