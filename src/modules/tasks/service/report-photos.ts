// Досылка фото отчёта. Доступа к самой заявке не нужно: бывший исполнитель досылает снимки только в свой отчёт.
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { conflict, fromDbError, HttpError, notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { insertPhoto, uploadedOf } from '../repo/photos.ts';
import { cleanPhoto } from './image.ts';
import { dimensions } from './photos.ts';
import { settle } from './report-flow.ts';
import { lockReport } from './reports.ts';
import { viewOne } from './report-view.ts';
import { photoPath, saveFile } from './storage.ts';

/** Файл, который записала эта попытка: не состоялась транзакция — его убирает вызывающий. */
export interface Written {
  path: string | null;
}

export async function put(db: PoolClient, me: Principal, reportId: string, photoId: string, body: Buffer, declared: string, written: Written) {
  const { task, report } = await lockReport(db, reportId);
  if (report.authorId !== me.userId || !report.photoIds.includes(photoId)) throw notFound();
  const photo = cleanPhoto(body, declared);
  if (!photo) throw new HttpError(415, 'unsupported_media_type', 'Нужен снимок JPEG или PNG; файл не того вида или повреждён');
  const sha256 = createHash('sha256').update(photo.bytes).digest('hex');
  const prior = (await uploadedOf(db, [photoId])).get(photoId);
  if (prior) {
    if (prior.sha256 !== sha256 || prior.authorId !== me.userId) throw conflict('Фото с этим номером уже сохранено, а снимок другой', 'photo_id_reused');
    return viewOne(db, me, reportId);
  }
  // Неполный отчёт отключённого ждёт решения: сотрудника включили снова — недостающие снимки ещё можно прислать.
  if (report.state !== 'uploading' && !(report.state === 'awaiting_review' && report.authorOffAt)) throw conflict('Отчёт уже не принимает фото', 'bad_state');
  const size = await dimensions(photo.bytes);
  // Сначала строка, потом файл: занятый номер снимка обнаружится до записи на диск.
  await insertPhoto(db, {
    id: photoId, orgId: me.orgId, taskId: task.id, authorId: me.userId, contentType: photo.type, sizeBytes: photo.bytes.length, sha256, reportId, ...size,
  }).catch((e) => Promise.reject(fromDbError(e) ?? e));
  written.path = photoPath(me.orgId, task.id, photoId, photo.type);
  await saveFile(written.path, photo.bytes);
  await settle(db, me, task, reportId);
  return viewOne(db, me, reportId);
}

export async function file(db: PoolClient, me: Principal, reportId: string, photoId: string) {
  const report = await viewOne(db, me, reportId);
  const photo = (await uploadedOf(db, [photoId])).get(photoId);
  if (!photo || !report.photos.some((p) => p.id === photoId && p.uploaded)) throw notFound();
  return { type: photo.contentType, path: photoPath(me.orgId, report.taskId, photoId, photo.contentType) };
}
