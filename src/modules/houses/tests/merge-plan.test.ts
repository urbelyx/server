import { describe, expect, it } from 'vitest';
import { houseTokens, isUnusedMark, settlementOf } from '../service/address.ts';
import { planMerges, summarize, type MergeCandidate } from '../service/merge-plan.ts';

let n = 0;
const h = (text: string, number: string, extra: Partial<MergeCandidate> = {}): MergeCandidate => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  address: { text, street: text.split(', ').at(-2) ?? null, number, settlement: null },
  active: true, serviceId: null, openAccounts: 0, tasks: 0, createdAt: '2026-12-18T00:00:00.000Z', ...extra,
});

describe('слова дома: литера и корпус из текста', () => {
  it('литера, которой нет в поле номера, берётся из текста', () => {
    expect(houseTokens({ text: 'Баймак, ООО "Теплосеть", Баймак, АЛИБАЕВА, д.53а', street: 'АЛИБАЕВА', number: '53' })).toEqual(['алибаева', '53а']);
    expect(houseTokens({ text: 'Баймак, Баймак, АЛИБАЕВА, д.53', street: 'АЛИБАЕВА', number: '53' })).toEqual(['алибаева', '53']);
    expect(houseTokens({ text: 'Район 1, Юбилейная ул, д.11 в', street: 'Юбилейная ул', number: '11' })).toEqual(['юбилейная', '11в']);
  });
  it('пометка «не исп» и улица с числом не мешают', () => {
    expect(houseTokens({ text: 'Район 3, Буфер, Белова ул, д.14 не испол', street: 'Белова ул', number: '14' })).toEqual(['белова', '14']);
    expect(houseTokens({ text: 'Район 3, 8 Марта ул, д.8', street: '8 Марта ул', number: '8' })).toEqual(['8', 'марта']);
    expect(houseTokens({ text: 'Район 3, Буфер, Белова ул, д.10/1 не испол', street: 'Белова ул', number: '10' })).toEqual(['белова', '10/1']);
    expect(houseTokens({ text: 'Район 3, Буфер, БЕЛОВА, д.24 /1', street: 'БЕЛОВА', number: '24' })).toEqual(['белова', '24/1']);
    expect(houseTokens({ text: 'Баймак, ООО "Теплосеть", Баймак, ЧЕКМАРЕВА, д.5/ 1', street: 'ЧЕКМАРЕВА', number: '5' })).toEqual(['чекмарева', '5/1']);
    expect(houseTokens({ text: 'Район 3, Буфер, Горняков пр-кт, д.13не исп с 01.05.2015', street: 'Горняков пр-кт', number: '13' })).toEqual(['горняков', '13']);
  });
  it('пометка «не исп.» и населённый пункт', () => {
    expect(isUnusedMark('Район 3, Белова ул, д.14 не испол')).toBe(true);
    expect(isUnusedMark('Район 3, Белова ул, д.14 не испс 01.02.2020')).toBe(true);
    expect(isUnusedMark('Район 3, Неисправная ул, д.1')).toBe(false);
    expect(isUnusedMark('Район 3, Буфер, Горняков пр-кт, д.13не исп с 01.05.2015')).toBe(true);
    expect(isUnusedMark('Район 3, Кирова ул, д.23 не использ с 01.08.14')).toBe(true);
    expect(settlementOf({ text: 'Мусор, Булякова ул, д.1', street: 'Булякова ул' })).toBe('');
    expect(settlementOf({ text: 'Мусор, Учалинская ул, д.14', street: 'Учалинская ул' })).toBe('');
    expect(settlementOf({ text: 'Баймак, ООО "Теплосеть", Баймак, АЛИБАЕВА, д.53' })).toBe('баймак');
    expect(settlementOf({ text: 'Район 4 ООО "ИРКЦ", Участок 6, Белова ул, д.14' })).toBe('');
    expect(settlementOf({ text: 'с. Другое, ул. Садовая, д. 9', settlement: 'с. Другое' })).toBe('с другое');
  });
});

describe('план склейки', () => {
  it('один дом из нескольких объектов: главный — используемый, с участком и счетами', () => {
    const unused = h('Район 3, Буфер, Белова ул, д.14 не испол', '14', { openAccounts: 10 });
    const buffer = h('Район 3, Буфер, Белова ул, д.14', '14', { openAccounts: 10, serviceId: 's3' });
    const main = h('Район 4 ООО "ИРКЦ", Участок 6, Белова ул, д.14', '14', { openAccounts: 16, serviceId: 's3', tasks: 2 });
    const [g, ...rest] = planMerges([unused, buffer, main]);
    expect(rest).toHaveLength(0);
    expect(g!.into.id).toBe(main.id);
    expect(g!.from.map((f) => f.id).sort()).toEqual([unused.id, buffer.id].sort());
    expect(g!.disputes).toEqual([]);
    expect(g!.serviceId).toBe('s3');
    expect(g!.unused).toBe(1);
  });

  it('разные литеры и корпуса — разные дома; разные участки или посёлки — спорная группа', () => {
    const groups = planMerges([
      h('Баймак, Баймак, АЛИБАЕВА, д.53', '53'), h('Баймак, Баймак, АЛИБАЕВА, д.53а', '53'),
      h('Район 1, Мира ул, д.7', '7', { serviceId: 'a' }), h('Район 2, Мира ул, д.7', '7', { serviceId: 'b' }),
      h('Район 1, Садовая ул, д.9', '9'), h('Баймак, Садовая ул, д.9', '9'),
    ]);
    expect(groups.map((g) => [g.key, g.disputes])).toEqual([
      ['мира 7', ['services_differ']],
      ['садовая 9', ['settlements_differ']],
    ]);
    const all = [...groups.flatMap((g) => [g.into, ...g.from])];
    expect(summarize(all, groups)).toMatchObject({ housesBefore: 4, housesAfter: 4, safeGroups: 0, disputedGroups: 2 });
    expect(summarize(all, groups, true)).toMatchObject({ housesAfter: 2, housesMerged: 2 });
  });

  it('служебный раздел ниже, разные ЖЭУ учётной системы — спорная группа (разбор 22.12)', () => {
    const closed = h('Район 3, Закрытые дома (созд. 05.2023), Булякова ул, д.3', '3', { openAccounts: 99 });
    const live = h('Район 6 ООО "Комсервис", Участок 4, Булякова ул, д.3', '3', { openAccounts: 48 });
    const [g] = planMerges([closed, live]);
    expect(g!.into.id).toBe(live.id);
    const [m] = planMerges([
      h('Район 3, Закрытые дома, Маяковского ул, д.1', '1', { units: ['ЖЭУ-4'] }),
      h('Район 2, Участок 6, Маяковского ул, д.1', '1', { units: ['ЖЭУ-3'] }),
      h('Район 4 ООО "ИРКЦ", Участок 5, Маяковского ул, д.1 не исп', '1', { units: ['ЖЭУ-1'] }),
    ]);
    expect(m!.disputes).toEqual(['units_differ']);
    expect(isUnusedMark('Район 3, Коммунистическая ул, д.22снесен 16,03,2015')).toBe(true);
    expect(isUnusedMark('Район 7, Интернациональный ул, д.1 не изп')).toBe(true);
    expect(houseTokens({ text: 'Район 1, Лермонтова ул, д.17-а', street: 'Лермонтова ул', number: '17' })).toEqual(['лермонтова', '17а']);
  });
});

describe('разбор 22.12', () => {
  it('номер из «д.» в тексте, дробь не из квартиры, главный — со счетами (разбор 22.12)', () => {
    expect(houseTokens({ text: 'Район 3, Горняков пр-кт, д.62', street: 'Горняков пр-кт', number: '6' })).toEqual(['горняков', '62']);
    expect(houseTokens({ text: 'Район 3, Белова ул, д.24/1не исп', street: 'Белова ул', number: '24' })).toEqual(['белова', '24/1']);
    expect(houseTokens({ text: 'Район 3, Белова ул, д.24/1снесен', street: 'Белова ул', number: '24' })).toEqual(['белова', '24/1']);
    expect(houseTokens({ text: 'Район 3, Белова ул, д.13не исп', street: 'Белова ул', number: '13' })).toEqual(['белова', '13']);
    // «24-15» у жителя — дом и квартира, а не корпус: не превращаем в дробь.
    expect(houseTokens({ text: 'Горняков 24-15' })).not.toContain('24/15');
    // Пустая копия ниже копии со счетами из служебного раздела; ЖЭУ не перевешивает число счетов.
    const empty = h('Заки Валиди ул, д.25', '25');
    const buf = h('Район 3, Буфер, Заки Валиди ул, д.25', '25', { openAccounts: 8 });
    expect(planMerges([empty, buf])[0]!.into.id).toBe(buf.id);
    const few = h('Район 1, Участок 6, Белова ул, д.18/1', '18', { openAccounts: 4, units: ['ЖЭУ-3'] });
    const many = h('Район 3, Участок 7, Белова ул, д.18/1', '18', { openAccounts: 58 });
    expect(planMerges([few, many])[0]!.into.id).toBe(many.id);
  });
});
