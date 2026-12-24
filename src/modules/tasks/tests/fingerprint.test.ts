import { describe, expect, it } from 'vitest';
import { fingerprint } from '../service/fingerprint.ts';

describe('отпечаток содержимого', () => {
  it('порядок полей, пустые поля и версия не важны', () => {
    const a = fingerprint({ note: 'x', fieldResult: { outcome: 'done', seal: '1' }, expectedVersion: 3 });
    expect(fingerprint({ fieldResult: { seal: '1', outcome: 'done' }, note: 'x', sealNote: undefined, expectedVersion: 4 })).toBe(a);
  });
  it('другое значение, вложенное поле, порядок списка — другое содержимое', () => {
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: '1' }));
    expect(fingerprint({ f: { a: 1 } })).not.toBe(fingerprint({ f: { a: 2 } }));
    expect(fingerprint({ l: [1, 2] })).not.toBe(fingerprint({ l: [2, 1] }));
  });
  it('пустое тело и снимок', () => {
    expect(fingerprint(undefined)).toBe(fingerprint({}));
    expect(fingerprint(Buffer.from([1, 2]))).not.toBe(fingerprint(Buffer.from([1, 3])));
  });
});
