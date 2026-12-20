// Проверка и очистка снимка без сторонних библиотек: вид файла — по первым байтам, сведения о месте съёмки,
// устройстве и времени (EXIF, XMP, комментарии, текстовые куски PNG) вырезаются. Поворот снимка сохраняется.
export type PhotoType = 'image/jpeg' | 'image/png';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_DROP = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

export function sniff(bytes: Buffer): PhotoType | null {
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  return null;
}

/** Поворот из EXIF (тег 0x0112), 1–8; нет или не разобрать — null. */
export function exifOrientation(app1: Buffer): number | null {
  if (app1.length < 14 || app1.toString('latin1', 0, 6) !== 'Exif\0\0') return null;
  const tiff = app1.subarray(6);
  const le = tiff.toString('latin1', 0, 2) === 'II';
  if (!le && tiff.toString('latin1', 0, 2) !== 'MM') return null;
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > tiff.length) return null;
    if (u16(at) === 0x0112) {
      const v = u16(at + 8);
      return v >= 1 && v <= 8 ? v : null;
    }
  }
  return null;
}

/** Минимальный EXIF только с поворотом — чтобы снимок не лёг набок. */
function orientationSegment(value: number): Buffer {
  const body = Buffer.alloc(6 + 8 + 2 + 12 + 4);
  body.write('Exif\0\0', 0, 'latin1');
  body.write('II', 6, 'latin1');
  body.writeUInt16LE(42, 8);
  body.writeUInt32LE(8, 10);
  body.writeUInt16LE(1, 14);
  body.writeUInt16LE(0x0112, 16);
  body.writeUInt16LE(3, 18);
  body.writeUInt32LE(1, 20);
  body.writeUInt16LE(value, 24);
  body.writeUInt32LE(0, 28);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** JPEG: убрать APP1–APP15 (кроме APP14 — цвета) и комментарии до начала данных снимка. */
export function cleanJpeg(bytes: Buffer): Buffer | null {
  const out: Buffer[] = [bytes.subarray(0, 2)];
  let orientation: number | null = null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xda) {
      // EXIF ставится сразу после JFIF (APP0), если он есть.
      if (orientation && orientation !== 1) out.splice(out[1]?.[1] === 0xe0 ? 2 : 1, 0, orientationSegment(orientation));
      out.push(bytes.subarray(at));
      return Buffer.concat(out);
    }
    const length = bytes.readUInt16BE(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    const segment = bytes.subarray(at, at + 2 + length);
    const isApp = marker >= 0xe1 && marker <= 0xef && marker !== 0xee;
    if (marker === 0xe1) orientation ??= exifOrientation(segment.subarray(4));
    if (!isApp && marker !== 0xfe) out.push(segment);
    at += 2 + length;
  }
  return null;
}

/** PNG: убрать текстовые куски, EXIF и время. Конец файла (IEND) обязателен. */
export function cleanPng(bytes: Buffer): Buffer | null {
  const out: Buffer[] = [bytes.subarray(0, 8)];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    if (!PNG_DROP.has(type)) out.push(bytes.subarray(at, end));
    if (type === 'IEND') return Buffer.concat(out);
    at = end;
  }
  return null;
}

/** Снимок, очищенный от лишних сведений, или null, если файл повреждён или не того вида. */
export function cleanPhoto(bytes: Buffer, declared: string): { type: PhotoType; bytes: Buffer } | null {
  const type = sniff(bytes);
  if (!type || type !== declared) return null;
  const cleaned = type === 'image/jpeg' ? cleanJpeg(bytes) : cleanPng(bytes);
  return cleaned ? { type, bytes: cleaned } : null;
}
