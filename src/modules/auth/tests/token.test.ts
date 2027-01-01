import { expect, it } from 'vitest';
import { expiresAt } from '../service/token.ts';

it('вход в панель переживает смену 12 часов с пересменкой, вход в приложение — 30 дней', () => {
  const now = new Date('2027-01-01T03:00:00Z');
  expect(expiresAt('web', now)).toBe('2027-01-01T17:00:00.000Z');
  expect(expiresAt('android', now)).toBe('2027-01-31T03:00:00.000Z');
});
