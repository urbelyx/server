import { describe, expect, it } from 'vitest';
import { checkHours, DEFAULT_HOURS, intakeAt, type BotHours } from '../service/bot-hours.ts';

// 22.12.2026 — вторник. Екатеринбург = UTC+5.
const h: BotHours = { ...DEFAULT_HOURS, mode: 'schedule' };
const at = (local: string) => new Date(`${local}:00+05:00`);

describe('часы приёма бота', () => {
  it('по умолчанию — круглосуточно', () => {
    expect(intakeAt(DEFAULT_HOURS, at('2026-12-27T03:00'))).toEqual({ open: true, next: null });
  });

  it('по местному времени, граница конца не входит', () => {
    expect(intakeAt(h, at('2026-12-22T08:00')).open).toBe(true);
    expect(intakeAt(h, at('2026-12-22T17:29')).open).toBe(true);
    expect(intakeAt(h, at('2026-12-22T17:30'))).toEqual({ open: false, next: { inDays: 1, weekday: 2, date: '2026-12-23', from: '08:00' } });
    expect(intakeAt(h, at('2026-12-22T05:00')).next).toMatchObject({ inDays: 0, from: '08:00' });
  });

  it('пятница вечером — понедельник; праздник пропускается, рабочая суббота учитывается', () => {
    expect(intakeAt(h, at('2026-12-25T18:00')).next).toMatchObject({ inDays: 3, date: '2026-12-28' });
    expect(intakeAt({ ...h, closedDates: ['2026-12-28'] }, at('2026-12-25T18:00')).next!.date).toBe('2026-12-29');
    expect(intakeAt({ ...h, openDates: ['2026-12-26'] }, at('2026-12-26T10:00')).open).toBe(true);
  });

  it('ошибки в графике не сохраняются', () => {
    const day = { open: true, from: '18:00', to: '09:00' };
    expect(() => checkHours({ ...h, week: { ...h.week, mon: day } })).toThrow();
    expect(() => checkHours({ ...h, timezone: 'Asia/Нигде' })).toThrow();
    expect(() => checkHours({ ...h, closedDates: ['2026-02-30'] })).toThrow();
    expect(() => checkHours(h)).not.toThrow();
  });
});
