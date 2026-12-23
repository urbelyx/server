import { describe, expect, it } from 'vitest';
import { sectionPatterns } from '../service/address.ts';
import { standingOf } from '../service/standing.ts';

const OWN = sectionPatterns(['Район 1', 'Район 4']);
const rec = (text: string, extra: object = {}) =>
  ({ self: false, active: true, address: { text }, houseAddress: { text: 'Район 8, Выдуманная ул, д.5' }, serviceId: null, ...extra });

describe('чей дом по всем записям адреса', () => {
  it('своя действующая запись рядом с чужой — свой дом с участком своей записи', () => {
    const r = standingOf([rec('Район 6, Выдуманная ул, д.5', { self: true, serviceId: 'чужой' }), rec('Район 1, Выдуманная ул, д.5', { serviceId: 'z1' })], OWN);
    expect(r).toEqual({ kind: 'own', serviceId: 'z1' });
  });

  it('только чужие записи — чужой, участок из карточки не берётся; Район 10 — не Район 1', () => {
    expect(standingOf([rec('Район 8, Выдуманная ул, д.5', { self: true, serviceId: 'z1' })], OWN)).toEqual({ kind: 'foreign', serviceId: null });
    expect(standingOf([rec('Район 10, Выдуманная ул, д.5', { self: true })], OWN).kind).toBe('foreign');
  });

  it('своя запись «не исп.» или неактивна — неясно', () => {
    expect(standingOf([rec('Район 8, Выдуманная ул, д.5', { self: true }), rec('Район 1, Выдуманная ул, д.5 не исп')], OWN).kind).toBe('unclear');
    expect(standingOf([rec('Район 1, Выдуманная ул, д.5', { self: true, active: false })], OWN).kind).toBe('unclear');
  });

  it('две свои записи с разными участками и нет записей — неясно', () => {
    const two = [rec('Район 1, Выдуманная ул, д.5', { serviceId: 'z1' }), rec('Район 4, Выдуманная ул, д.5', { serviceId: 'z2' })];
    expect(standingOf(two, OWN).kind).toBe('unclear');
    expect(standingOf([], OWN).kind).toBe('unclear');
  });

  it('тот же адрес в другом посёлке: оба названы — чужой, назван один — неясно', () => {
    const at = (settlement: string | null) => ({ text: 'Район 8, Выдуманная ул, д.5', settlement });
    const own = { text: 'Район 1, Выдуманная ул, д.5', settlement: 'Дальнее' };
    expect(standingOf([rec('', { self: true, address: at('Ближнее'), houseAddress: at('Ближнее') }), rec('', { address: own })], OWN).kind).toBe('foreign');
    expect(standingOf([rec('', { self: true, address: at(null), houseAddress: at(null) }), rec('', { address: own })], OWN).kind).toBe('unclear');
  });
});
