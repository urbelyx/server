import { describe, expect, it } from 'vitest';
import type { JournalRow } from '../../journal/index.ts';
import { hasStarted, lastAssignment, timeline } from '../service/report-assignment.ts';
import { changesSince, contentStamp } from '../service/report-content.ts';
import { holdFor } from '../service/report-flow.ts';
import { closesTask } from '../service/report-review.ts';

const now = { title: 'Течь', workTypeId: 'w1', workTypeTitle: 'Течь', address: { text: 'ул. Тест, 1', premise: '5', entrance: '1' }, description: 'Капает' };
const seen = { title: 'Течь', workTypeId: 'w1', workTypeTitle: 'Течь', address: { text: 'ул. Тест, 1', premise: '5', entrance: '1' }, description: 'Капает' };
const row = (action: string, details: Record<string, unknown>, at = '2026-01-01T10:00:00Z', actorId: string | null = 'boss'): JournalRow =>
  ({ id: `${action}-${at}`, at, actorId, action, details });

describe('что изменилось в заявке', () => {
  it('ничего; пробелы и пустая строка не считаются', () => {
    expect(changesSince(seen, now)).toEqual([]);
    expect(changesSince({ ...seen, description: ' Капает ', address: { ...seen.address, text: 'ул.  Тест, 1' } }, now)).toEqual([]);
    expect(changesSince({ ...seen, description: '' }, { ...now, description: null })).toEqual([]);
    expect(changesSince(null, now)).toEqual([]);
  });
  it('адрес, квартира, подъезд, вид работ, содержание — каждое отдельно', () => {
    const fields = (n: typeof now) => changesSince(seen, n).map((c) => c.field);
    expect(fields({ ...now, address: { ...now.address, text: 'ул. Тест, 2' } })).toEqual(['address']);
    expect(fields({ ...now, address: { ...now.address, premise: '6' } })).toEqual(['premise']);
    expect(fields({ ...now, address: { ...now.address, entrance: '2' } })).toEqual(['entrance']);
    expect(fields({ ...now, workTypeId: 'w2', workTypeTitle: 'Засор', title: 'Засор' })).toEqual(['work_type']);
    expect(fields({ ...now, description: 'Льёт' })).toEqual(['description']);
  });
  it('метка меняется вместе с содержанием', () => {
    expect(contentStamp(now)).toBe(contentStamp({ ...now }));
    expect(contentStamp(now)).not.toBe(contentStamp({ ...now, description: 'Льёт' }));
  });
});

describe('назначение по журналу', () => {
  const rows = [
    row('tasks.created', { serviceId: 's1', assigneeId: null }, '2026-01-01T08:00:00Z'),
    row('tasks.assign', { assigneeId: 'a' }, '2026-01-01T09:00:00Z'),
    row('tasks.transfer', { serviceId: 's2', assigneeId: null }, '2026-01-01T10:00:00Z'),
    row('tasks.assign', { assigneeId: 'b' }, '2026-01-01T11:00:00Z'),
  ];
  it('служба — та, где заявка была тогда; кого не назначали — нет назначения', () => {
    expect(lastAssignment(rows, 'a')).toMatchObject({ id: rows[1]!.id, serviceId: 's1' });
    expect(lastAssignment(rows, 'b')).toMatchObject({ serviceId: 's2' });
    expect(lastAssignment(rows, 'c')).toBeNull();
  });
  it('приступил — только по действиям самого исполнителя после назначения', () => {
    expect(hasStarted(rows, 'b')).toBe(false);
    expect(hasStarted([...rows, row('tasks.start', { assigneeId: 'b' }, '2026-01-01T12:00:00Z', 'b')], 'b')).toBe(true);
    expect(hasStarted([row('tasks.start', { assigneeId: 'b' }, '2026-01-01T07:00:00Z', 'b'), ...rows], 'b')).toBe(false);
  });
  it('лента: работа после передачи так и стоит после передачи, у каждого времени подписаны часы', () => {
    const t = timeline(rows, {
      authorId: 'a', performedAt: '2026-01-01T10:30:00Z', composedAt: '2026-01-01T10:40:00Z',
      sentAt: '2026-01-01T13:00:00Z', receivedAt: '2026-01-01T13:00:05Z', photosAt: null,
    });
    expect(t.map((e) => `${e.event}:${e.clock}`)).toEqual([
      'assigned:server', 'transferred:server', 'performed:phone', 'composed:phone', 'reassigned:server', 'sent:phone', 'received:server',
    ]);
  });
});

describe('куда идёт отчёт', () => {
  const task = { status: 'in_progress' as const, assigneeId: 'a', serviceId: 's1' };
  const report = { authorId: 'a', serviceId: 's1', otherWork: null };
  const change = [{ field: 'address' as const, from: '1', to: '2' }];
  it('решает нынешнее состояние заявки', () => {
    const f = { task, report, wasAssigned: true, changes: [] };
    expect(holdFor(f)).toBeNull();
    expect(holdFor({ ...f, changes: change })).toBe('content_changed');
    expect(holdFor({ ...f, report: { ...report, otherWork: 'Другое' } })).toBe('other_work');
    expect(holdFor({ ...f, task: { ...task, assigneeId: 'b' }, changes: change })).toBe('reassigned');
    expect(holdFor({ ...f, task: { ...task, assigneeId: null, serviceId: 's2' } })).toBe('transferred');
    expect(holdFor({ ...f, task: { ...task, status: 'cancelled' } })).toBe('cancelled');
    expect(holdFor({ ...f, task: { ...task, status: 'done' } })).toBe('already_done');
  });
  it('автора отключили — отчёт сам не проводится, но закрытая или переданная заявка важнее', () => {
    const f = { task, report, wasAssigned: true, changes: [], authorOff: true };
    expect(holdFor(f)).toBe('author_off');
    expect(holdFor({ ...f, changes: change })).toBe('author_off');
    expect(holdFor({ ...f, task: { ...task, assigneeId: 'b' } })).toBe('reassigned');
    expect(holdFor({ ...f, task: { ...task, status: 'closed' } })).toBe('closed');
  });
  it('закрытие заявки принятым отчётом', () => {
    const open = { status: 'assigned' as const };
    expect(closesTask(open, false, false)).toBe(true);
    expect(closesTask(open, true, false)).toBe(false);
    expect(() => closesTask(open, true, false, 'close')).toThrow(/другое/);
    expect(() => closesTask(open, false, true)).toThrow(/приступил/);
    expect(closesTask(open, false, true, 'continue')).toBe(false);
    expect(closesTask(open, false, true, 'close')).toBe(true);
    expect(closesTask({ status: 'closed' }, false, false)).toBe(false);
  });
});
