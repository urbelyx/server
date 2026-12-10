import { describe, expect, it } from 'vitest';
import { decideDelivery, dueAt, nextStatus } from '../service/rules.ts';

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
