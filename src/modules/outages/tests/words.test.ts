import { describe, expect, it } from 'vitest';
import { callComplaint, isPlannedNotice, ownFault, saysWholeHouse } from '../service/words.ts';

const call = (text: string, topic = 'Прочее') => callComplaint({ topic, text });

describe('жалоба «нет ресурса» в звонке', () => {
  it.each([
    ['нет холодной воды', ['cold_water']], ['Нет горячей воды с утра', ['hot_water']], ['нет ГВС', ['hot_water']],
    ['нет хол и горячей воды', ['hot_water']], ['отсутствует холодная и горячая вода', ['hot_water', 'cold_water']],
    ['нет отопления во всем доме', ['heating']], ['батареи холодные', ['heating']], ['нет света', ['electricity']], ['нет воды', ['cold_water']],
  ])('%s', (text, want) => expect(call(text)).toEqual(expect.arrayContaining(want as string[])));

  it('ресурс берётся из темы, если в тексте его нет; только тема — тоже жалоба', () => {
    expect(call('нет с утра', 'Отопление')).toEqual(['heating']);
    expect(callComplaint({ topic: 'Нет электроэнергии', text: null })).toEqual(['electricity']);
  });

  it.each([
    'течёт кран, нет холодной воды', 'нет воды только у нас', 'нет света, у соседей есть', 'нет света, выбивает автомат',
    'слабый напор холодной воды', 'еле тёплые батареи', 'в одной комнате нет отопления', 'засор канализации', 'прорвало трубу, воды нет',
  ])('своя неисправность или не отсутствие — обычный порядок: %s', (text) => expect(call(text)).toBeNull());
});

describe('плановое отключение', () => {
  it.each(['Плановое отключение холодной воды 24.12 с 9 до 17', 'Отключение ГВС в связи с ремонтными работами', 'ППР на подстанции'])('%s — сообщение', (text) =>
    expect(isPlannedNotice('Прочее', text)).toBe(true));
  it.each(['нет воды, почему не предупредили о плановом отключении', 'после планового отключения нет света', 'просит сказать когда плановые работы', 'нет воды'])('%s — заявка', (text) =>
    expect(isPlannedNotice('Прочее', text)).toBe(false));
});

describe('масштаб', () => {
  it('весь дом и только у меня', () => {
    expect(saysWholeHouse('нет воды во всём доме')).toBe(true);
    expect(saysWholeHouse('нет воды, у соседей тоже нет')).toBe(true);
    expect(saysWholeHouse('нет воды')).toBe(false);
    expect(ownFault('нет воды только у меня')).toBe(true);
    expect(ownFault('нет воды')).toBe(false);
  });
});
