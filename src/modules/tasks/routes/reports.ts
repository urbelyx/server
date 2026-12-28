import type { FastifyInstance } from 'fastify';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { HttpError } from '../../../http/errors.ts';
import { PHOTO_MAX_BYTES } from '../service/photos.ts';
import * as photos from '../service/report-photos.ts';
import { recheck, type RecheckInput } from '../service/report-recheck.ts';
import * as review from '../service/report-review.ts';
import * as view from '../service/report-view.ts';
import { confirm, create, type ConfirmInput, type ReportInput } from '../service/reports.ts';
import { smallOf } from '../service/small.ts';
import { readPhotoFile, removeFile } from '../service/storage.ts';
import { acting, opts } from './common.ts';

type Tid = { taskId: string };
type Rid = { reportId: string };
type Pid = Rid & { photoId: string };
const TYPES = ['image/jpeg', 'image/png'];

/** Отчёты с телефона: приём без потерь, досылка фото, подтверждение и разбор. */
export function reportRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  app.get<{ Params: Tid }>('/tasks/:taskId/reports', opts('listTaskReports'), async (req) =>
    inOrg(ctx, req, (db, me) => view.listOfTask(db, me, req.params.taskId)),
  );
  app.post<{ Params: Tid; Body: ReportInput }>('/tasks/:taskId/reports', opts('createTaskReport'), async (req, reply) =>
    reply.code(201).send(await acting(ctx, req, `report:${req.params.taskId}`, (db, me) => create(db, me, req.params.taskId, req.body),
      { words: { about: { taskId: req.params.taskId }, said: req.body.text } })),
  );
  app.get<{ Querystring: view.WaitingQuery }>('/task-reports', opts('listReports'), async (req) =>
    inOrg(ctx, req, (db, me) => view.listWaiting(db, me, req.query)),
  );
  app.get<{ Params: Rid }>('/task-reports/:reportId', opts('getReport'), async (req) =>
    inOrg(ctx, req, (db, me) => view.viewOne(db, me, req.params.reportId)),
  );
  photoRoutes(app, ctx);
  decisionRoutes(app, ctx);
}

function photoRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  const path = '/task-reports/:reportId/photos/:photoId';
  app.get<{ Params: Pid; Querystring: { size?: 'full' | 'small' } }>(path, opts('getReportPhoto'), async (req, reply) => {
    const file = await inOrg(ctx, req, (db, me) => photos.file(db, me, req.params.reportId, req.params.photoId));
    const small = req.query.size === 'small';
    const bytes = small ? await smallOf(file.path) : await readPhotoFile(file.path);
    return reply
      .headers({ 'content-type': small ? 'image/jpeg' : file.type, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' })
      .send(bytes);
  });
  app.put<{ Params: Pid; Body: Buffer }>(path, { ...opts('putReportPhoto'), bodyLimit: PHOTO_MAX_BYTES }, async (req) => {
    const declared = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
    if (!TYPES.includes(declared) || !Buffer.isBuffer(req.body)) throw new HttpError(415, 'unsupported_media_type', 'Нужен снимок JPEG или PNG');
    const written: photos.Written = { path: null };
    try {
      return await inOrg(ctx, req, (db, me) => photos.put(db, me, req.params.reportId, req.params.photoId, req.body, declared, written));
    } catch (err) {
      if (written.path) await removeFile(written.path);
      throw err;
    }
  });
}

function decisionRoutes(app: FastifyInstance, ctx: ModuleContext): void {
  const at = (action: string) => `/task-reports/:reportId/${action}`;
  app.post<{ Params: Rid; Body: ConfirmInput }>(at('confirm'), opts('confirmReport'), async (req) =>
    acting(ctx, req, `report-confirm:${req.params.reportId}`, (db, me) => confirm(db, me, req.params.reportId, req.body),
      { words: { about: { reportId: req.params.reportId }, said: req.body.otherWork } }),
  );
  app.post<{ Params: Rid }>(at('take-over'), opts('takeOverReport'), async (req) =>
    acting(ctx, req, `report-take:${req.params.reportId}`, (db, me) => review.takeOver(db, me, req.params.reportId)),
  );
  app.post<{ Params: Rid; Body: { text: string } }>(at('opinion'), opts('addReportOpinion'), async (req) =>
    acting(ctx, req, `report-opinion:${req.params.reportId}`, (db, me) => review.addOpinion(db, me, req.params.reportId, req.body.text),
      { words: { about: { reportId: req.params.reportId }, said: req.body.text } }),
  );
  app.post<{ Params: Rid; Body?: { currentWork?: review.CurrentWork } }>(at('accept'), opts('acceptReport'), async (req) =>
    acting(ctx, req, `report-accept:${req.params.reportId}`, (db, me) => review.accept(db, me, req.params.reportId, req.body?.currentWork)),
  );
  app.post<{ Params: Rid; Body: RecheckInput }>(at('recheck'), opts('recheckReport'), async (req) =>
    acting(ctx, req, `report-recheck:${req.params.reportId}`, (db, me) => recheck(db, me, req.params.reportId, req.body),
      { words: { about: { reportId: req.params.reportId }, said: req.body.note } }),
  );
  app.post<{ Params: Rid; Body: { reason: string } }>(at('reject'), opts('rejectReport'), async (req) =>
    acting(ctx, req, `report-reject:${req.params.reportId}`, (db, me) => review.reject(db, me, req.params.reportId, req.body.reason),
      { words: { about: { reportId: req.params.reportId }, said: req.body.reason } }),
  );
}
