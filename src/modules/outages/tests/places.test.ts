import { describe, expect, it } from 'vitest';
import { fitOf, intersects, overlap, partlyRestored, unitsOf, type PlaceState } from '../service/places.ts';

const now = new Date('2026-12-23T10:00:00Z');
const hour = (h: number) => new Date(now.getTime() + h * 3600_000);
const row = (part: PlaceState['part'], name: string | null, restoredAt: Date | null = null, confirmed = true): PlaceState =>
  ({ houseId: 'h', part, name, confirmedAt: confirmed ? hour(-2) : null, restoredAt });

describe('места', () => {
  it('«Подъезд 2», «под. 2» и «2» — один подъезд; без подъездов и стояков — весь дом', () => {
    expect(unitsOf([{ houseId: 'h', entrances: ['Подъезд 2', '2', 'под. 2'], risers: [' ванная ', 'Ванная'] }]))
      .toEqual([{ houseId: 'h', part: 'entrance', name: '2' }, { houseId: 'h', part: 'riser', name: 'ванная' }]);
    expect(unitsOf([{ houseId: 'h' }, { houseId: 'h', entrances: [' '] }])).toEqual([{ houseId: 'h', part: 'house', name: null }]);
  });

  it('дом пересекается со всем в нём, разные подъезды — нет', () => {
    const e = (name: string) => ({ houseId: 'h', part: 'entrance' as const, name });
    expect(intersects({ houseId: 'h', part: 'house', name: null }, e('1'))).toBe(true);
    expect(intersects(e('1'), e('2'))).toBe(false);
    expect(intersects(e('1'), { ...e('1'), houseId: 'x' })).toBe(false);
  });
});

describe('действует ли по адресу', () => {
  it('весь дом, но подъезд 2 уже восстановлен', () => {
    const places = [row('house', null), row('entrance', '2', hour(-1))];
    expect(fitOf(places, 'h', null, now)).toBe('part');
    expect(fitOf(places, 'h', null, hour(-1.5))).toBe('whole');
    expect(fitOf(places, 'h', 'подъезд 2', now)).toBeNull();
    expect(fitOf(places, 'h', '1', now)).toBe('whole');
    expect(fitOf(places, 'x', null, now)).toBeNull();
  });

  it('включён один стояк: где он проходит, неизвестно, решает человек', () => {
    const house = [row('house', null), row('riser', 'кухня', hour(-1))];
    expect(fitOf(house, 'h', '1', now)).toBe('part');
    expect(fitOf(house, 'h', null, now)).toBe('part');
    const porch = (riser: Date | null, entrance: Date | null) => [row('entrance', '2', entrance), row('riser', 'кухня', riser)];
    expect(fitOf(porch(hour(-1), null), 'h', '2', now)).toBe('part');
    expect(fitOf(porch(null, hour(-1)), 'h', '2', now)).toBe('part');
    expect(fitOf(porch(hour(-1), hour(-1)), 'h', '2', now)).toBeNull();
    expect(partlyRestored(house, 'h', now)).toBe(true);
    expect(partlyRestored([row('house', null, hour(-1))], 'h', now)).toBe(false);
    expect(partlyRestored(house, 'x', now)).toBe(false);
  });

  it('только подъезд: другой подъезд не попадает, неизвестный — под вопросом', () => {
    const places = [row('entrance', '1')];
    expect(fitOf(places, 'h', '1', now)).toBe('whole');
    expect(fitOf(places, 'h', '3', now)).toBeNull();
    expect(fitOf(places, 'h', null, now)).toBe('part');
    expect(fitOf([row('riser', 'кухня')], 'h', '3', now)).toBe('part');
  });

  it('неподтверждённое не действует; восстановленное позже звонка — действовало', () => {
    expect(fitOf([row('house', null, null, false)], 'h', null, now)).toBeNull();
    expect(fitOf([row('house', null, hour(1))], 'h', null, now)).toBe('whole');
  });
});

describe('пересечение по времени', () => {
  const p = (from: number, to: number | null) => ({ plannedStartAt: hour(from), actualStartAt: null, plannedEndAt: to === null ? null : hour(to) });
  it('прошедший срок — ещё не восстановление', () => {
    expect(overlap(p(-5, -2), p(-1, 3), now)).toBe(true);
    expect(overlap(p(24, 26), p(26, 28), now)).toBe(false);
    expect(overlap(p(-5, -2), p(48, 50), now)).toBe(false);
    expect(overlap(p(-1, null), p(2, 3), now)).toBe(true);
  });
});
