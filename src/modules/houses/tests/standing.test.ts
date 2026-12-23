import { describe, expect, it } from 'vitest';
import { standingOf as decide } from '../service/standing-rules.ts';
import type { AddressRecord } from '../repo/standing.ts';

const OWN = {
  own: ['Район 1', 'Район 4'], ignored: ['Район 3'],
  partners: [
    { id: 'p8', kinds: ['management'], sections: ['Район 8', 'Район 9'] }, { id: 'p6', kinds: ['management', 'billing'], sections: ['Район 6'] },
    { id: 'p10', kinds: ['supply'], sections: ['Район 10'] }, { id: 'p7', kinds: [] as string[], sections: ['Район 7'] }, { id: 'p0', kinds: ['management'], sections: [] },
  ],
};
const standingOf = (r: AddressRecord[], rules: typeof OWN) => {
  const { kind, serviceId, conflict, partnerId } = decide(r, rules);
  return { kind, serviceId, conflict, partnerId };
};
const rec = (text: string, extra: object = {}) =>
  ({ houseId: 'h', self: false, active: true, openAccounts: null, address: { text }, houseAddress: { text: 'Район 8, Выдуманная ул, д.5' }, serviceId: null, ...extra });

const own = rec('Район 1, Выдуманная ул, д.5', { self: true, serviceId: 'z1' });
const mine = { kind: 'own', serviceId: 'z1', conflict: false };

describe('свой дом и записи других организаций', () => {
  it('несколько организаций у дома — не спор: ресурсы, без подтверждённой функции, не из справочника', () => {
    for (const n of ['Район 10', 'Район 7', 'Район 2']) {
      const other = rec(`${n}, Выдуманная ул, д.5`, { openAccounts: 3 });
      expect(standingOf([own, other], OWN)).toMatchObject(mine);
      expect(standingOf([{ ...other, self: true }, { ...own, self: false }], OWN)).toMatchObject(mine);
      expect(standingOf([rec('Район 8, Выдуманная ул, д.5', { self: true }), other], OWN)).toMatchObject({ kind: 'foreign', partnerId: 'p8' });
    }
    expect(standingOf([rec('Район 7, Выдуманная ул, д.5', { self: true })], OWN)).toMatchObject({ kind: 'foreign', partnerId: null });
  });

  it('вторая действующая управляющая — решает диспетчер, с какой бы записи ни пришли', () => {
    const other = rec('Район 6, Выдуманная ул, д.5', { openAccounts: 3 });
    expect(standingOf([own, other], OWN)).toMatchObject({ kind: 'unclear', conflict: true, serviceId: null });
    expect(standingOf([{ ...other, self: true }, { ...own, self: false }], OWN)).toMatchObject({ kind: 'unclear', conflict: true });
  });

  it('вторая запись не действует или о доме не говорит — дом свой', () => {
    for (const other of [
      rec('Район 6, Выдуманная ул, д.5', { openAccounts: 0 }), rec('Район 6, Выдуманная ул, д.5', { active: false }),
      rec('Район 6, Выдуманная ул, д.5 не исп'), rec('Район 3, Выдуманная ул, д.5'), rec('Мусор, Выдуманная ул, д.5'),
    ]) expect(standingOf([own, other], OWN)).toMatchObject(mine);
    // Звонок записан на «Район 3», а дом свой.
    expect(standingOf([rec('Район 3, Выдуманная ул, д.5', { self: true }), { ...own, self: false }], OWN)).toMatchObject(mine);
    expect(standingOf([rec('Район 3, Выдуманная ул, д.5', { self: true })], OWN)).toMatchObject({ kind: 'unclear', conflict: false });
  });
});

describe('чужой дом, участок и населённый пункт', () => {
  it('чужой дом: организация по разделу; два раздела одной — не спор; две управляющие — неясно чей', () => {
    const r = (n: string, x: object = {}) => rec(`${n}, Выдуманная ул, д.5`, x);
    expect(standingOf([r('Район 8', { self: true }), r('Район 9')], OWN)).toMatchObject({ kind: 'foreign', partnerId: 'p8' });
    expect(standingOf([r('Район 2', { self: true })], OWN)).toMatchObject({ kind: 'foreign', partnerId: null });
    expect(standingOf([r('Район 8', { self: true }), r('Район 6')], OWN)).toMatchObject({ kind: 'unclear', conflict: false });
    expect(standingOf([r('Район 8', { self: true }), r('Район 6', { openAccounts: 0 })], OWN)).toMatchObject({ kind: 'foreign', partnerId: 'p8' });
  });

  it('только чужие записи — чужой, участок из карточки не берётся; Район 10 — не Район 1', () => {
    expect(standingOf([rec('Район 8, Выдуманная ул, д.5', { self: true, serviceId: 'z1' })], OWN)).toMatchObject({ kind: 'foreign', serviceId: null });
    expect(standingOf([rec('Район 10, Выдуманная ул, д.5', { self: true })], OWN).kind).toBe('foreign');
  });

  it('своя запись «не исп.» или неактивна — неясно', () => {
    expect(standingOf([rec('Район 8, Выдуманная ул, д.5', { self: true }), rec('Район 1, Выдуманная ул, д.5 не исп')], OWN).kind).toBe('unclear');
    expect(standingOf([rec('Район 1, Выдуманная ул, д.5', { self: true, active: false })], OWN).kind).toBe('unclear');
  });

  it('две свои записи с разными участками — дом наш, участок не подтверждён; нет записей — неясно', () => {
    const two = [rec('Район 1, Выдуманная ул, д.5', { serviceId: 'z1' }), rec('Район 4, Выдуманная ул, д.5', { serviceId: 'z2' })];
    expect(standingOf(two, OWN)).toMatchObject({ kind: 'own', serviceId: null });
    expect(standingOf([own, two[1]!], OWN)).toMatchObject(mine);
    expect(standingOf([{ ...own, serviceId: null }, two[0]!], OWN)).toMatchObject(mine);
    expect(standingOf([{ ...own, serviceId: null }], OWN)).toMatchObject({ kind: 'own', serviceId: null });
    expect(standingOf([], OWN).kind).toBe('unclear');
  });

  it('тот же адрес в другом посёлке: оба названы — чужой, назван один — неясно', () => {
    const at = (settlement: string | null) => ({ text: 'Район 8, Выдуманная ул, д.5', settlement });
    const own = { text: 'Район 1, Выдуманная ул, д.5', settlement: 'Дальнее' };
    expect(standingOf([rec('', { self: true, address: at('Ближнее'), houseAddress: at('Ближнее') }), rec('', { address: own })], OWN).kind).toBe('foreign');
    expect(standingOf([rec('', { self: true, address: at(null), houseAddress: at(null) }), rec('', { address: own })], OWN).kind).toBe('unclear');
  });
});
