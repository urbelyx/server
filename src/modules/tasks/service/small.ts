// Уменьшенная копия снимка для списков и карточки: JPEG до 480 точек по длинной стороне.
// Делается при первом запросе и лежит рядом с оригиналом (<снимок>.small.jpg). Поворот учитывается,
// сведения о съёмке в копию не попадают.
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { saveFile } from './storage.ts';

export const SMALL_SIDE = 480;

export const smallPath = (original: string): string => original.replace(/\.(jpg|png)$/, '.small.jpg');

export async function makeSmall(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes, { failOn: 'error' })
    .rotate()
    .resize(SMALL_SIDE, SMALL_SIDE, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 75, mozjpeg: true })
    .toBuffer();
}

/** Уменьшенная копия: готовая с диска или сделанная сейчас. */
export async function smallOf(original: string): Promise<Buffer> {
  const path = smallPath(original);
  const ready = await readFile(path).catch(() => null);
  if (ready) return ready;
  const small = await makeSmall(await readFile(original));
  await saveFile(path, small).catch(() => undefined);
  return small;
}
