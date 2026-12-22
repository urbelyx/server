// Фото жителя: приём от бота, выдача сотруднику, уборка неприложенных. Снимок всегда пересохраняется в JPEG:
// так пропадают сведения о месте и устройстве, а чужой файл под видом картинки не проходит.
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type pg from 'pg';
import type { PoolClient } from 'pg';
import sharp from 'sharp';
import { withOrg } from '../../../db/pool.ts';
import { HttpError, notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { organizationIds, photosDir, readPhotoFile, removeFile, saveFile, smallOf, smallPath, taskToView } from '../../tasks/index.ts';
import * as repo from '../repo/photos.ts';

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
const SIDE = 2000;
const MAX_PIXELS = 60_000_000;
/** Черновик может ждать открытия приёма несколько дней — фото хранится дольше выходных. */
const LOOSE_DAYS = 7;
const KINDS = new Set(['jpeg', 'png', 'webp']);

const pathOf = (orgId: string, id: string) => join(photosDir(), orgId, 'channel', `${id}.jpg`);

async function toJpeg(body: Buffer) {
  try {
    const image = sharp(body, { failOn: 'error', limitInputPixels: MAX_PIXELS });
    if (!KINDS.has((await image.metadata()).format ?? '')) throw new Error();
    return await image.rotate().resize(SIDE, SIDE, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' })
      .jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
  } catch {
    throw new HttpError(415, 'unsupported_media_type', 'Нужен снимок JPEG, PNG или WebP; файл не того вида или повреждён');
  }
}

export interface PhotoInput {
  channel: string;
  eventId: string;
  index: number;
}

/** Сохранить снимок до события. Повтор той же отправки возвращает прежний номер. */
export async function receivePhoto(pool: pg.Pool, orgId: string, p: PhotoInput, body: Buffer): Promise<{ id: string }> {
  const find = () => withOrg(pool, orgId, (db) => repo.photoOfEvent(db, p.channel, p.eventId, p.index));
  const known = await find();
  if (known) return { id: known };
  const { data, info } = await toJpeg(body);
  const id = randomUUID();
  const path = pathOf(orgId, id);
  await saveFile(path, data);
  const sha256 = createHash('sha256').update(data).digest('hex');
  let saved = false;
  try {
    saved = await withOrg(pool, orgId, (db) =>
      repo.insertPhoto(db, { id, orgId, ...p, sizeBytes: data.length, sha256, width: info.width, height: info.height }));
  } finally {
    if (!saved) await removeFile(path);
  }
  return { id: saved ? id : (await find())! };
}

/** Путь снимка, если сотрудник видит задачу и снимок приложен именно к ней. */
export async function residentPhotoPath(db: PoolClient, me: Principal, taskId: string, photoId: string): Promise<string> {
  await taskToView(db, me, taskId);
  if (!(await repo.photosOfTask(db, taskId)).some((p) => p.id === photoId)) throw notFound();
  return pathOf(me.orgId, photoId);
}

export const readResidentPhoto = (path: string, small: boolean): Promise<Buffer> => (small ? smallOf(path) : readPhotoFile(path));

/** Раз в час: убрать фото, которые так и не приложили к заявке. */
export async function runPhotoCleanup(pool: pg.Pool): Promise<number> {
  let n = 0;
  for (const orgId of await organizationIds(pool)) {
    const ids = await withOrg(pool, orgId, (db) => repo.takeLoosePhotos(db, LOOSE_DAYS));
    for (const id of ids) {
      await removeFile(pathOf(orgId, id));
      await removeFile(smallPath(pathOf(orgId, id)));
    }
    n += ids.length;
  }
  return n;
}
