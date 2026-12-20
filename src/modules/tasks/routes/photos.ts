import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { HttpError } from '../../../http/errors.ts';
import * as photos from '../service/photos.ts';
import { smallOf, smallPath } from '../service/small.ts';
import { photoPath, readPhotoFile, removeFile } from '../service/storage.ts';
import { acting, opts } from './common.ts';

type Tid = { taskId: string };
type Pid = Tid & { photoId: string };
const TYPES = ['image/jpeg', 'image/png'];

/** Фото к задаче. Снимок приходит телом запроса как есть (не формой). */
export function photoRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.addContentTypeParser(TYPES, { parseAs: 'buffer', bodyLimit: photos.PHOTO_MAX_BYTES }, (_req, body, done) => done(null, body));

  app.get<{ Params: Tid }>('/tasks/:taskId/photos', opts('listTaskPhotos'), async (req) =>
    inOrg(ctx, req, (db, me) => photos.list(db, me, req.params.taskId)),
  );

  app.post<{ Params: Tid; Body: Buffer }>(
    '/tasks/:taskId/photos',
    { ...opts('addTaskPhoto'), bodyLimit: photos.PHOTO_MAX_BYTES },
    async (req, reply) => {
      const declared = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
      if (!TYPES.includes(declared) || !Buffer.isBuffer(req.body)) {
        throw new HttpError(415, 'unsupported_media_type', 'Нужен снимок JPEG или PNG');
      }
      const photoId = photos.newPhotoId();
      try {
        const saved = await acting(ctx, req, `photo:${req.params.taskId}`, (db, me) =>
          photos.add(db, me, req.params.taskId, photoId, req.body, declared));
        return reply.code(201).send(saved);
      } catch (err) {
        // Транзакция не состоялась — файл этого снимка не нужен.
        for (const type of ['image/jpeg', 'image/png'] as const) {
          await removeFile(photoPath(req.principal!.orgId, req.params.taskId, photoId, type)).catch(() => undefined);
        }
        throw err;
      }
    },
  );

  app.get<{ Params: Pid; Querystring: { size?: 'full' | 'small' } }>('/tasks/:taskId/photos/:photoId', opts('getTaskPhoto'), async (req, reply) => {
    const file = await inOrg(ctx, req, (db, me) => photos.photoFile(db, me, req.params.taskId, req.params.photoId));
    const small = req.query.size === 'small';
    const bytes = small ? await smallOf(file.path) : await readPhotoFile(file.path);
    return reply
      .headers({ 'content-type': small ? 'image/jpeg' : file.type, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' })
      .send(bytes);
  });

  app.delete<{ Params: Pid }>('/tasks/:taskId/photos/:photoId', opts('deleteTaskPhoto'), async (req, reply) => {
    const path = await inOrg(ctx, req, (db, me) => photos.remove(db, me, req.params.taskId, req.params.photoId));
    await removeFile(path);
    await removeFile(smallPath(path));
    return reply.code(204).send();
  });
}
