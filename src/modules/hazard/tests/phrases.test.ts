// [4-H9] Обязательные фразы каждого вида и похожие обычные. Новую фразу добавляют в список, а чинят — способ (service/signs.ts, lexicon.ts).
import { describe, expect, it } from 'vitest';
import { hintsTrouble, saidDangers, type HazardKind } from '../index.ts';
import { CALM } from './calm-phrases.ts';
import { DANGEROUS } from '../../../testing/danger-phrases.ts';

describe.each(Object.entries(DANGEROUS) as [HazardKind, string[]][])('[4-H9] %s', (kind, phrases) => {
  it.each(phrases)('%s', (text) => {
    expect(saidDangers(text)).toContain(kind);
    // Бот принимает такое как жалобу, даже если вид опасности не ясен.
    expect(hintsTrouble(text) || saidDangers(text).length > 0).toBe(true);
  });
});

it('[4-H9] обычные обращения тревогу не поднимают', () => {
  expect(CALM.filter((t) => saidDangers(t).length)).toEqual([]);
});

describe('одно событие и разные', () => {
  it.each<[string, HazardKind[]]>([
    ['Прорвало трубу. Хлещет кипяток', ['burst']],
    ['У нас опять течёт. В подъезде. Прямо на электрический щиток. Уже искры пошли', ['electric_water']],
    ['Пахнет газом. Искрит щиток', ['gas', 'electricity']],
    ['Открытый люк во дворе. Прорвало трубу в подвале', ['open_shaft', 'flood']],
    ['Взорвало трубу в подвале', ['flood']],
    ['Взорвалась батарея на кухне', ['burst']],
    ['Взорвалась газовая колонка', ['explosion']],
    ['Взорвало трубу, пахнет газом', ['gas', 'flood']],
    ['Год назад взорвало трубу. Пахнет газом', ['gas']],
    ['Розетка не работает, кран капает', []],
    ['Не искрит, но в щитке дым', ['fire']],
    ['Пахнет в подъезде, но не газом', []],
  ])('%s', (text, kinds) => expect(saidDangers(text)).toEqual(kinds));
});

it('длинное сообщение читается быстро', () => {
  const long = Array.from({ length: 80 }, (_, i) => `В ${i + 1} квартире капает кран и холодные батареи`).join('. ');
  const at = performance.now();
  saidDangers(long);
  expect(performance.now() - at).toBeLessThan(500);
});
