import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { HttpError } from '../../../http/errors.ts';
import { schemaFor } from '../../../http/schema.ts';
import { failedMessages, retryMessage } from '../service/failed.ts';
import { markRead, residentMessages } from '../service/messages.ts';
import type { CloseInput } from '../service/unparsed-answer.ts';
import { closeUnparsed, unparsedMessages } from '../service/unparsed.ts';
import { PHOTO_MAX_BYTES, readResidentPhoto, receivePhoto, residentPhotoPath, type PhotoInput } from '../service/photos.ts';

const opts = (operationId: string) => ({ config: { operationId }, schema: schemaFor(operationId) });
type Tid = { taskId: string };

/** Фото от бота и переписка с жителем в карточке задачи. */
export async function talkRoutes(app: FastifyInstance, ctx: ModuleContext): Promise<void> {
  const types = ['image/jpeg', 'image/png', 'image/webp'];
  app.addContentTypeParser(types, { parseAs: 'buffer', bodyLimit: PHOTO_MAX_BYTES }, (_req, body, done) => done(null, body));
  app.post<{ Querystring: PhotoInput; Body: Buffer }>(
    '/channel/photos', { ...opts('channelPhoto'), bodyLimit: PHOTO_MAX_BYTES }, async (req, reply) => {
      if (!ctx.pool) throw new Error('База не подключена');
      if (!Buffer.isBuffer(req.body)) throw new HttpError(415, 'unsupported_media_type', 'Нужен снимок JPEG, PNG или WebP');
      const { channel, eventId, index } = req.query;
      return reply.code(201).send(await receivePhoto(ctx.pool, req.principal!.orgId, { channel, eventId, index }, req.body));
    },
  );
  app.get<{ Params: Tid }>('/tasks/:taskId/resident-messages', opts('listResidentMessages'), async (req) =>
    inOrg(ctx, req, (db, me) => residentMessages(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid }>('/tasks/:taskId/resident-messages/read', opts('markResidentMessagesRead'), async (req, reply) => {
    await inOrg(ctx, req, (db, me) => markRead(db, me, req.params.taskId));
    return reply.code(204).send();
  });
  app.get<{ Params: Tid & { photoId: string }; Querystring: { size?: 'full' | 'small' } }>(
    '/tasks/:taskId/resident-messages/photos/:photoId', opts('getResidentPhoto'), async (req, reply) => {
      const path = await inOrg(ctx, req, (db, me) => residentPhotoPath(db, me, req.params.taskId, req.params.photoId));
      return reply.headers({ 'content-type': 'image/jpeg', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' })
        .send(await readResidentPhoto(path, req.query.size === 'small'));
    },
  );
  app.get<{ Querystring: { limit?: number } }>('/resident-messages/failed', opts('listFailedResidentMessages'), async (req) =>
    inOrg(ctx, req, (db, me) => failedMessages(db, me, req.query.limit ?? 50)),
  );
  app.post<{ Params: { messageId: string } }>(
    '/resident-messages/failed/:messageId/retry', opts('retryResidentMessage'), async (req, reply) => {
      await inOrg(ctx, req, (db, me) => retryMessage(db, me, req.params.messageId));
      return reply.code(204).send();
    },
  );
  app.get<{ Querystring: { limit?: number } }>('/resident-messages/unparsed', opts('listUnparsedResidentMessages'), async (req) =>
    inOrg(ctx, req, (db, me) => unparsedMessages(db, me, req.query.limit ?? 50)),
  );
  app.post<{ Params: { messageId: string }; Body: CloseInput }>(
    '/resident-messages/unparsed/:messageId/close', opts('closeUnparsedResidentMessage'), async (req, reply) => {
      await inOrg(ctx, req, (db, me) => closeUnparsed(db, me, req.params.messageId, req.body));
      return reply.code(204).send();
    },
  );
}
