import { describe, expect, it } from 'vitest';
import { allKnown } from '../service/known.ts';
import { additionOf, callComplaint, complaintOf, isPlannedNotice, ownFault, saysWholeHouse } from '../service/words.ts';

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

describe('что сказано о ресурсе', () => {
  const of = (text: string | null, ...topics: string[]) => complaintOf({ topics, text });
  it('«нет воды» — холодная, но может быть и горячая; названная вода догадку снимает', () => {
    expect(of('нет воды')).toMatchObject({ resources: ['cold_water'], anyWater: true, lack: true, own: false });
    expect(of('нет горячей воды')).toMatchObject({ resources: ['hot_water'], anyWater: false });
    expect(of('нет воды и света').resources).toEqual(['electricity', 'cold_water']);
  });
  it('тема помогает, только если текст ресурса не назвал и тема называет один', () => {
    expect(of('нет с утра', 'Отопление', 'Прочее').resources).toEqual(['heating']);
    expect(of('нет с утра', 'Отопление, горячая вода').resources).toEqual([]);
    expect(of('нет отопления', 'Нет воды').resources).toEqual(['heating']);
  });
  it('слабый напор — не отсутствие', () => expect(of('слабый напор холодной воды')).toMatchObject({ resources: ['cold_water'], lack: false, own: false }));
});

describe('житель дописал к заявке', () => {
  it.each(['Спасибо', 'Хорошо, жду', 'Спасибо большое!!', 'ок', '👍', '🙏🏻', ''])('«%s» — ничего не меняет', (t) => expect(additionOf(t, false)).toEqual({}));
  it.each([
    ['Течёт кран только у меня', { own: true, unclear: true }],
    ['Света тоже нет', { resources: ['electricity'] }],
    ['Нет горячей воды', { resources: ['hot_water'] }],
    ['Воды до сих пор нет', { water: true }],
    ['Когда починят?', { unclear: true }],
    ['Воду уже дали, спасибо', { water: true, unclear: true }],
    ['да', { unclear: true }],
    ['😡', { unclear: true }],
  ])('«%s»', (t, expected) => expect(additionOf(t, false)).toEqual(expected));
  it('фото или просьба позвонить — читает человек, даже со «спасибо»', () => {
    expect(additionOf('', true)).toEqual({ unclear: true });
    expect(additionOf('Спасибо', true)).toEqual({ unclear: true });
    expect(additionOf('Воды нет', true)).toEqual({ water: true, unclear: true });
  });
});

describe('понятны ли все слова', () => {
  const place = 'ул. Выдуманная, 15';
  it.each([
    'НЕТ ХВС', 'нет хол. воды во всем доме', 'Нет хол. и гор. воды', 'отсутствует холодная вода', 'нет ХВС у соседей тоже', 'Воды нет с утра, когда дадут?', 'Холодная вода не идёт',
    'Здравствуйте! Нет холодной воды, подскажите пожалуйста, когда включат', 'Выдуманная 15 кв 3: нет ХВС', 'На Выдуманной 15 нет воды, кв. 7', 'Отключили свет во всём доме', 'Батареи холодные',
    'нет холодной воды\nПодано жителем через мессенджер.', '', null,
  ])('понятно: %s', (t) => expect(allKnown(t, place)).toBe(true));
  it.each([
    'Нет холодной воды, в подвале шумит', 'Нет холодной воды, дверь не закрывается', 'Холодной воды нет уже неделю', 'Нет воды третий день', 'Нет воды в 3 подъезде', 'Нет холодной воды, горячая идёт',
    'Нет холодной воды, внизу всё нормально', 'Нет воды на Садовой', 'нет воды\nОпасность: житель не знает — уточнить.',
  ])('читает человек: %s', (t) => expect(allKnown(t, place)).toBe(false));
  it('вторая вода упомянута, но не распознана как жалоба — понято не всё', () => {
    const known = (text: string) => complaintOf({ topics: [], text }).known;
    expect(known('Нет холодной воды, и горячей')).toBe(false);
    expect(known('Нет холодной и горячей воды')).toBe(true);
  });
  it.each(['У соседей вода есть', 'Нет воды, а у соседей она есть', 'В пятой квартире вода есть', 'Из трубы бежит вода', 'В подвале фонтан', 'Гудит труба'])('отдельная неисправность: %s', (t) => expect(ownFault(t)).toBe(true));
  it.each(['У соседей тоже нет воды', 'Вода не бежит', 'У соседей воды нет, когда дадут'])('не отдельная неисправность: %s', (t) => expect(ownFault(t)).toBe(false));
});
