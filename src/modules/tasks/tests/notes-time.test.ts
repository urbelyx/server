import { describe, expect, it } from 'vitest';
import { phoneTimes, writtenAt } from '../service/notes.ts';

const at = '2030-01-02T12:00:00.000Z';
const phone = (composedAt: string | null, sentAt: string | null) => writtenAt(at, { composedAt, sentAt });

describe('когда запись сделана на самом деле', () => {
  it('время прихода минус ожидание в телефоне', () => {
    expect(phone('2030-01-01T10:00:00Z', '2030-01-01T11:30:00Z')).toBe('2030-01-02T10:30:00.000Z');
  });
  it('сразу отправленная, переведённые назад или на месяцы часы — просто время прихода', () => {
    expect(phone('2030-01-01T10:00:00Z', '2030-01-01T10:00:20Z')).toBeNull();
    expect(phone('2030-01-01T10:00:00Z', '2030-01-01T09:00:00Z')).toBeNull();
    expect(phone('2030-01-01T10:00:00Z', '2030-06-01T10:00:00Z')).toBeNull();
    expect(phone(null, '2030-01-01T09:00:00Z')).toBeNull();
  });
  it('нужны оба времени', () => {
    expect(phoneTimes({ text: 'а', composedAt: at })).toBeUndefined();
    expect(phoneTimes({ text: 'а', composedAt: at, sentAt: at })).toEqual({ composedAt: at, sentAt: at });
  });
});
