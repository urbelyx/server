import { createHash, randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { conflict, forbidden, HttpError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/photos.ts';
import { getTask, getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { allows, canView } from './access.ts';
import { notVisible } from './moved.ts';
import sharp from 'sharp';
import { cleanPhoto } from './image.ts';
import { photoPath, saveFile } from './storage.ts';

export const PHOTO_LIMIT = 10;
export const PHOTO_MAX_BYTES = 8 * 1024 * 1024;
/** Снимать и убирать фото можно, пока работа идёт. */
const OPEN_FOR_PHOTOS = ['assigned', 'in_progress'];

export async function visibleTask(db: PoolClient, me: Principal, taskId: string, lock: boolean): Promise<Task> {
  const task = lock ? await getTaskForUpdate(db, taskId) : await getTask(db, taskId);
  if (!task || !canView(me, task)) throw await notVisible(db, me, task);
  return task;
}

/** Менять фото: право отмечать выполнение над этой задачей (своя — исполнителю, служба — мастеру) и работа идёт. */
async function taskForChange(db: PoolClient, me: Principal, taskId: string): Promise<Task> {
  const task = await visibleTask(db, me, taskId, true);
  if (!allows(me, 'tasks.complete', task)) throw forbidden();
  if (task.quiet) throw conflict('Задача из прошлого — только учёт', 'quiet_task');
  if (!OPEN_FOR_PHOTOS.includes(task.status)) {
    throw conflict('Фото прикладывают, пока задача назначена или в работе', 'bad_status');
  }
  return task;
}

export async function list(db: PoolClient, me: Principal, taskId: string) {
  await visibleTask(db, me, taskId, false);
  return { items: await repo.listPhotos(db, taskId), limit: PHOTO_LIMIT };
}

export async function photoFile(db: PoolClient, me: Principal, taskId: string, photoId: string) {
  await visibleTask(db, me, taskId, false);
  const photo = await repo.getPhoto(db, taskId, photoId);
  if (!photo) throw notFound();
  return { type: photo.contentType, path: photoPath(me.orgId, taskId, photo.id, photo.contentType) };
}

/**
 * Сохранить снимок: проверка вида и очистка, файл на диск, запись в базу и журнал в одной транзакции.
 * Путь файла известен заранее — если транзакция не состоится, вызывающий удаляет файл.
 */
export async function add(db: PoolClient, me: Principal, taskId: string, photoId: string, body: Buffer, declared: string) {
  const task = await taskForChange(db, me, taskId);
  if ((await repo.countPhotos(db, taskId)) >= PHOTO_LIMIT) {
    throw conflict(`К задаче можно приложить не больше ${PHOTO_LIMIT} фото`, 'photo_limit');
  }
  const photo = cleanPhoto(body, declared);
  if (!photo) throw new HttpError(415, 'unsupported_media_type', 'Нужен снимок JPEG или PNG; файл не того вида или повреждён');
  const sha256 = createHash('sha256').update(photo.bytes).digest('hex');
  await saveFile(photoPath(me.orgId, taskId, photoId, photo.type), photo.bytes);
  const size = await dimensions(photo.bytes);
  await repo.insertPhoto(db, { id: photoId, orgId: me.orgId, taskId, authorId: me.userId, contentType: photo.type, sizeBytes: photo.bytes.length, sha256, ...size });
  const details = { photoId, sizeBytes: photo.bytes.length, status: task.status };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.photo_added', objectType: 'task', objectId: taskId, details });
  return (await repo.getPhoto(db, taskId, photoId))!;
}

/** Убрать своё фото. Возвращает путь файла — его удаляют после записи в базу. */
export async function remove(db: PoolClient, me: Principal, taskId: string, photoId: string): Promise<string> {
  await taskForChange(db, me, taskId);
  const photo = await repo.getPhoto(db, taskId, photoId);
  if (!photo) throw notFound();
  if (photo.authorId !== me.userId) throw forbidden();
  if (await repo.isReportPhoto(db, photoId)) throw conflict('Фото уже в отчёте: пришлите исправленный отчёт', 'photo_in_report');
  await repo.markDeleted(db, photoId);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.photo_removed', objectType: 'task', objectId: taskId, details: { photoId } });
  return photoPath(me.orgId, taskId, photoId, photo.contentType);
}

/** Ширина и высота с учётом поворота снимка; не разобрать — null. */
export async function dimensions(bytes: Buffer): Promise<{ width: number | null; height: number | null }> {
  try {
    const m = await sharp(bytes).metadata();
    const turned = (m.orientation ?? 1) >= 5;
    const w = m.width ?? null;
    const h = m.height ?? null;
    return turned ? { width: h, height: w } : { width: w, height: h };
  } catch {
    return { width: null, height: null };
  }
}

export const newPhotoId = (): string => randomUUID();
