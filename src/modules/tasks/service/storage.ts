// Файлы снимков — на диске (папка PHOTOS_DIR), не в базе: база остаётся лёгкой, копию файлов делают отдельно.
// Путь: <организация>/<задача>/<снимок>.<jpg|png>. Запись через временный файл: обрыв не оставит половину снимка.
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { PhotoType } from './image.ts';

const UUID = /^[0-9a-f-]{36}$/;

export const photosDir = (): string => process.env.PHOTOS_DIR ?? '/var/lib/urbelyx/photos';

export function photoPath(orgId: string, taskId: string, photoId: string, type: PhotoType): string {
  if (![orgId, taskId, photoId].every((x) => UUID.test(x))) throw new Error('Неверный номер снимка');
  return join(photosDir(), orgId, taskId, `${photoId}.${type === 'image/png' ? 'png' : 'jpg'}`);
}

export async function saveFile(path: string, bytes: Buffer): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true, mode: 0o750 });
  const tmp = `${path}.part`;
  await writeFile(tmp, bytes, { mode: 0o640, flag: 'wx' });
  await rename(tmp, path);
}

export const readPhotoFile = (path: string): Promise<Buffer> => readFile(path);

/** Убрать файл, если он есть (откат несостоявшейся записи). */
export async function removeFile(path: string): Promise<void> {
  await unlink(path).catch(() => undefined);
  await unlink(`${path}.part`).catch(() => undefined);
}
