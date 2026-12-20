import { afterEach, describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, codeAt, openSecret, sealSecret, stepAt, verifyCode } from '../service/totp.ts';

// RFC 6238, приложение B: секрет "12345678901234567890", SHA-1.
const RFC = base32Encode(Buffer.from('12345678901234567890'));

describe('коды второго шага (TOTP)', () => {
  afterEach(() => {
    delete process.env.TWO_FACTOR_KEY;
  });

  it('совпадает с примерами RFC 6238 (последние 6 цифр)', () => {
    expect(codeAt(RFC, stepAt(59_000))).toBe('287082');
    expect(codeAt(RFC, stepAt(1_111_111_109_000))).toBe('081804');
    expect(codeAt(RFC, stepAt(2_000_000_000_000))).toBe('279037');
    expect(base32Decode(RFC).toString()).toBe('12345678901234567890');
  });

  it('допуск ±1 шаг; старый и уже принятый код не проходят', () => {
    const now = 1_700_000_000_000;
    const s = stepAt(now);
    expect(verifyCode(RFC, codeAt(RFC, s - 1), null, now)).toBe(s - 1);
    expect(verifyCode(RFC, codeAt(RFC, s + 1), null, now)).toBe(s + 1);
    expect(verifyCode(RFC, codeAt(RFC, s - 2), null, now)).toBeNull();
    expect(verifyCode(RFC, codeAt(RFC, s), s, now)).toBeNull();
    expect(verifyCode(RFC, 'abcdef', null, now)).toBeNull();
  });

  it('секрет шифруется ключом из окружения; без ключа — как есть', () => {
    expect(sealSecret('ABC')).toBe('ABC');
    process.env.TWO_FACTOR_KEY = 'a'.repeat(64);
    const sealed = sealSecret('ABCDEF');
    expect(sealed.startsWith('v1:')).toBe(true);
    expect(sealed).not.toContain('ABCDEF');
    expect(openSecret(sealed)).toBe('ABCDEF');
    expect(openSecret('PLAIN')).toBe('PLAIN');
    delete process.env.TWO_FACTOR_KEY;
    expect(() => openSecret(sealed)).toThrow();
  });
});
