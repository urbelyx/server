import { describe, expect, it } from 'vitest';
import { DEFAULTS } from '../repo/settings.ts';
import type { OutageRow, Silence } from '../repo/outages.ts';
import { nextDay, planOutages } from '../service/plan.ts';
import { labelAddress } from '../service/meters.ts';
import { statusOf } from '../service/days.ts';

const s = (meterId: string, lastDay: string | null, silentDays: number): Silence => ({
  meterId, lastDay, checkedFrom: '2026-12-01', checkedTo: '2026-12-14', silentDays,
});
const single = (meterId: string, startedDay: string, missingDays = 3): OutageRow => ({
  id: `o-${meterId}`, kind: 'single', meterId, meters: 1, startedDay, endedDay: null, missingDays, taskId: null,
});
const quiet = (n: number) => Array.from({ length: n }, (_, i) => s(`ok${i}`, '2026-12-14', 0));

describe('события «прибор молчит»', () => {
  it('один прибор молчит дольше порога при работающих соседях — открыть событие с первых пропущенных суток', () => {
    const p = planOutages([...quiet(9), s('m1', '2026-12-10', 4)], [], DEFAULTS);
    expect(p.open).toEqual([{ meterId: 'm1', startedDay: '2026-12-11', missingDays: 4 }]);
    expect(p.mass).toEqual({});
  });

  it('меньше порога — ничего; прибор без единой записи — с начала окна', () => {
    expect(planOutages([...quiet(9), s('m1', '2026-12-12', 2)], [], DEFAULTS).open).toEqual([]);
    expect(planOutages([...quiet(9), s('m2', null, 14)], [], DEFAULTS).open[0]?.startedDay).toBe('2026-12-01');
  });

  it('молчат многие — одно общее событие, событий по приборам нет', () => {
    const silent = ['a', 'b', 'c', 'd'].map((id) => s(id, '2026-12-09', 5));
    const p = planOutages([...quiet(6), ...silent], [], DEFAULTS);
    expect(p.open).toEqual([]);
    expect(p.mass.open).toMatchObject({ meters: 4, startedDay: '2026-12-10', missingDays: 5 });
  });

  it('открытое событие: обновить число суток, закрыть с приходом свежих суток', () => {
    const p = planOutages([...quiet(8), s('m1', '2026-12-08', 6), s('m2', '2026-12-14', 0)],
      [single('m1', '2026-12-09', 5), single('m2', '2026-12-09')], DEFAULTS);
    expect(p.update).toEqual([{ id: 'o-m1', missingDays: 6 }]);
    expect(p.close).toEqual([{ id: 'o-m2', endedDay: '2026-12-14' }]);
    expect(p.open).toEqual([]);
  });

  it('общий сбой прошёл — закрыть общее событие', () => {
    const mass: OutageRow = { ...single('x', '2026-12-10'), id: 'mass', kind: 'mass', meterId: null, meters: 4 };
    expect(planOutages(quiet(10), [mass], DEFAULTS).mass).toEqual({ close: { id: 'mass', endedDay: '2026-12-14' } });
  });

  it('следующие сутки через конец месяца и года', () => {
    expect(nextDay('2026-12-31')).toBe('2027-01-01');
    expect(nextDay('2026-02-28')).toBe('2026-03-01');
  });
});

describe('подпись прибора и отметка суток', () => {
  it('из подписи убираются ввод, пометки в скобках и «п.»; горячая вода узнаётся', () => {
    expect(labelAddress('Выдуманная, 12 (ввод 2)')).toMatchObject({ text: 'Выдуманная, 12', input: 'heating', note: 'В названии: ввод 2' });
    expect(labelAddress('Выдуманная, 12, ввод 1').text).toBe('Выдуманная, 12');
    expect(labelAddress('Выдуманная, 3 п.')).toMatchObject({ text: 'Выдуманная, 3', note: 'В названии: пометка «п.»' });
    expect(labelAddress('Выдуманная, 5 ГВС').input).toBe('hot_water');
    expect(labelAddress('Выдуманная, 7').note).toBeNull();
  });

  it('решение инженера важнее полноты строки', () => {
    const by = { reason: 'x', common: null, by: 'u', at: 't' };
    expect(statusOf({ complete: true, decision: null })).toBe('ok');
    expect(statusOf({ complete: false, decision: null })).toBe('incomplete');
    expect(statusOf({ complete: true, decision: { ...by, action: 'exclude' } })).toBe('excluded');
    expect(statusOf({ complete: false, decision: { ...by, action: 'correct' } })).toBe('corrected');
    expect(statusOf({ complete: false, decision: { ...by, action: 'include' } })).toBe('incomplete');
  });
});
