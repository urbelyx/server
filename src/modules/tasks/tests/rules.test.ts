import { describe, expect, it } from 'vitest';
import { decideDelivery, dueAt, escalationLevel, nextStatus } from '../service/rules.ts';

describe('доставка задачи по настройке службы', () => {
  it('on_duty: сразу первому дежурному', () => {
    expect(decideDelivery('on_duty', ['a', 'b'])).toMatchObject({ status: 'assigned', assigneeId: 'a', needsAttention: false });
  });
  it('on_duty без дежурного: в очередь с пометкой «нужен человек»', () => {
    expect(decideDelivery('on_duty', [])).toMatchObject({ status: 'new', needsAttention: true, attentionReason: 'no_one_on_duty' });
  });
  it('via_master и manual: в очередь службы', () => {
    expect(decideDelivery('via_master', ['a'])).toMatchObject({ status: 'new', assigneeId: null, needsAttention: false });
    expect(decideDelivery('manual', ['a'])).toMatchObject({ status: 'new', assigneeId: null });
  });
});

describe('переходы задачи', () => {
  it('разрешённые', () => {
    expect(nextStatus('start', 'assigned')).toBe('in_progress');
    expect(nextStatus('complete', 'in_progress')).toBe('done');
    expect(nextStatus('confirm', 'done')).toBe('closed');
    expect(nextStatus('assign', 'new')).toBe('assigned');
  });
  it('запрещённые — конфликт', () => {
    expect(() => nextStatus('confirm', 'in_progress')).toThrow(/невозможно/);
    expect(() => nextStatus('cancel', 'closed')).toThrow(/невозможно/);
    expect(() => nextStatus('start', 'new')).toThrow(/невозможно/);
  });
  it('срок по виду работ', () => {
    expect(dueAt(new Date('2026-01-01T00:00:00Z'), 90)).toBe('2026-01-01T01:30:00.000Z');
  });
});

describe('подъём задачи к начальству', () => {
  const cfg = { notTakenMinutes: 30, directorAfterMinutes: 1440 };
  const task = (status: 'new' | 'in_progress' | 'done') => ({
    status, createdAt: '2026-01-01T00:00:00Z', dueAt: '2026-01-01T02:00:00Z',
  });
  const at = (iso: string) => new Date(iso);

  it('вовремя — не поднимается', () => {
    expect(escalationLevel(task('new'), cfg, at('2026-01-01T00:20:00Z'))).toBe(0);
  });
  it('не взяли за 30 минут — мастер; в работе — нет', () => {
    expect(escalationLevel(task('new'), cfg, at('2026-01-01T00:31:00Z'))).toBe(1);
    expect(escalationLevel(task('in_progress'), cfg, at('2026-01-01T00:31:00Z'))).toBe(0);
  });
  it('срок прошёл — начальник службы, даже если в работе', () => {
    expect(escalationLevel(task('in_progress'), cfg, at('2026-01-01T02:01:00Z'))).toBe(2);
  });
  it('просрочка больше суток — директор', () => {
    expect(escalationLevel(task('new'), cfg, at('2026-01-02T02:01:00Z'))).toBe(3);
  });
  it('выключенные шаги и закрытые задачи', () => {
    const off = { notTakenMinutes: null, directorAfterMinutes: null };
    expect(escalationLevel(task('new'), off, at('2026-01-01T00:31:00Z'))).toBe(0);
    expect(escalationLevel(task('new'), off, at('2026-01-05T00:00:00Z'))).toBe(2);
    expect(escalationLevel(task('done'), cfg, at('2026-01-05T00:00:00Z'))).toBe(0);
  });
  it('«возможная авария» — сразу начальник службы, просрочка выше — директор', () => {
    const emergency = { ...task('new'), emergency: true };
    expect(escalationLevel(emergency, cfg, at('2026-01-01T00:01:00Z'))).toBe(2);
    expect(escalationLevel(emergency, cfg, at('2026-01-02T02:01:00Z'))).toBe(3);
    expect(escalationLevel({ ...task('done'), emergency: true }, cfg, at('2026-01-01T00:01:00Z'))).toBe(0);
  });
});
