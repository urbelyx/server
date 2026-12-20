import { describe, expect, it } from 'vitest';
import { cleanPhoto, exifOrientation, sniff } from '../service/image.ts';

/** Сегмент JPEG с маркером и телом. */
const seg = (marker: number, body: Buffer) => {
  const h = Buffer.from([0xff, marker, 0, 0]);
  h.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([h, body]);
};

/** EXIF (big-endian) с поворотом и «координатами» (тег 0x8825). */
function exif(orientation: number): Buffer {
  const t = Buffer.alloc(8 + 2 + 24 + 4);
  t.write('MM', 0, 'latin1');
  t.writeUInt16BE(42, 2);
  t.writeUInt32BE(8, 4);
  t.writeUInt16BE(2, 8);
  t.writeUInt16BE(0x0112, 10); t.writeUInt16BE(3, 12); t.writeUInt32BE(1, 14); t.writeUInt16BE(orientation, 18);
  t.writeUInt16BE(0x8825, 22); t.writeUInt16BE(4, 24); t.writeUInt32BE(1, 26); t.writeUInt32BE(999, 30);
  return Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), t]);
}

const SOI = Buffer.from([0xff, 0xd8]);
const JFIF = seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
const SOS_AND_DATA = Buffer.concat([seg(0xda, Buffer.alloc(10)), Buffer.from([1, 2, 3, 0xff, 0xd9])]);
const jpeg = (...parts: Buffer[]) => Buffer.concat([SOI, ...parts, SOS_AND_DATA]);

describe('проверка и очистка снимка', () => {
  it('вид файла — по первым байтам; не тот заявленный вид — отказ', () => {
    const j = jpeg(JFIF);
    expect(sniff(j)).toBe('image/jpeg');
    expect(cleanPhoto(j, 'image/png')).toBeNull();
    expect(cleanPhoto(Buffer.from('<svg>'), 'image/jpeg')).toBeNull();
  });

  it('JPEG: EXIF с координатами и комментарий вырезаются, поворот остаётся', () => {
    const raw = jpeg(JFIF, seg(0xe1, exif(6)), seg(0xfe, Buffer.from('ул. Ленина 1')));
    const out = cleanPhoto(raw, 'image/jpeg')!.bytes;
    expect(out.includes(Buffer.from('Ленина'))).toBe(false);
    expect(out.subarray(2, 2 + JFIF.length).equals(JFIF)).toBe(true);
    const app1 = out.subarray(2 + JFIF.length);
    expect(app1[1]).toBe(0xe1);
    expect(exifOrientation(app1.subarray(4, 4 + app1.readUInt16BE(2) - 2))).toBe(6);
    expect(out.includes(Buffer.from([0x88, 0x25]))).toBe(false);
    expect(out.subarray(out.length - SOS_AND_DATA.length).equals(SOS_AND_DATA)).toBe(true);
  });

  it('JPEG без поворота — без EXIF вовсе; обрезанный файл — отказ', () => {
    const out = cleanPhoto(jpeg(JFIF, seg(0xe1, exif(1))), 'image/jpeg')!.bytes;
    expect(out.equals(jpeg(JFIF))).toBe(true);
    expect(cleanPhoto(Buffer.concat([SOI, JFIF.subarray(0, 6)]), 'image/jpeg')).toBeNull();
  });

  it('PNG: текстовые куски вырезаются, без конца файла — отказ', () => {
    const chunk = (type: string, data: Buffer) => {
      const len = Buffer.alloc(4);
      len.writeUInt32BE(data.length);
      return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
    };
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = chunk('IHDR', Buffer.alloc(13));
    const raw = Buffer.concat([sig, ihdr, chunk('tEXt', Buffer.from('Comment\0адрес')), chunk('IDAT', Buffer.alloc(4)), chunk('IEND', Buffer.alloc(0))]);
    const out = cleanPhoto(raw, 'image/png')!.bytes;
    expect(out.includes(Buffer.from('tEXt'))).toBe(false);
    expect(out.includes(Buffer.from('IDAT'))).toBe(true);
    expect(cleanPhoto(Buffer.concat([sig, ihdr]), 'image/png')).toBeNull();
  });
});
