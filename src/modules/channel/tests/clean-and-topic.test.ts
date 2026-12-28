// Описание заявки без приветствия и адреса; уточнение течи для словаря видов работ (проверка на 207, 21.12).
import { describe, expect, it } from 'vitest';
import { stripParts } from '../service/address.ts';
import { handle } from '../service/engine.ts';
import { messengerTopic } from '../service/topic-code.ts';
import { emptyState, type Resident } from '../service/types.ts';
import { fakePorts } from './fake-ports.ts';

const nobody: Resident = { phone: null, lastAddress: null };
const first = async (text: string) => (await handle(fakePorts(), emptyState(), nobody, { kind: 'text', text })).state.draft;

describe('описание заявки', () => {
  it.each([
    ['Здравствуйте, Выдуманная 15 кв 7, течёт батарея', 'течёт батарея'],
    ['Добрый день! У нас по адресу ул. Выдуманная д. 15 кв. 7 нет горячей воды', 'У нас нет горячей воды'],
    ['здравствуйте. выдуманная 15-7 течёт стояк', 'течёт стояк'],
    ['Доброе утро. Пишу по адресу Выдуманная 15 квартира 7: протекает крыша', 'протекает крыша'],
    ['Выдуманная, дом 15, кв. 7. Здравствуйте! Нет отопления', 'Нет отопления'],
    ['Здравствуйте. Нет горячей воды. Адрес: Выдуманная 15 кв 7', 'Нет горячей воды.'],
    ['Привет течет труба', 'течет труба'],
    ['Добрый вечер, в подъезде не горит свет, Выдуманная 15, 2 подъезд', 'в подъезде не горит свет, 2 подъезд'],
  ])('%s', async (text, problem) => {
    expect((await first(text))?.problem).toBe(problem);
  });

  it('слово перед названием улицы не обрезается («в подъезд», «мусоропровод»)', async () => {
    const door = await first('не закрывается дверь в подъезд Выдуманная 15');
    expect(door?.problem).toBe('не закрывается дверь в подъезд');
    expect(door?.kind).toBe('intercom_door');
    expect((await first('забит мусоропровод Выдуманная 15'))?.kind).toBe('garbage_chute');
  });

  it('город из адреса дома убирается, другие слова — нет', () => {
    expect(stripParts('г. Сибай, Ленина 15, кв 7 не работает свет', ['кв 7'], ['ленина', '15'], 'г. Сибай, ул. Ленина, 15')).toBe('не работает свет');
    expect(stripParts('Сибай Ленина 15 нет воды', [], ['ленина', '15'], 'г. Сибай, ул. Ленина, 15')).toBe('нет воды');
    expect(stripParts('течёт кран, сибайская вода', [], [], 'г. Сибай, ул. Ленина, 15')).toBe('течёт кран, сибайская вода');
  });
});

it.each(['не горит свет в подъезде', 'Не горит лампочка в подъезде, Выдуманная 15', 'в подъезде не горит свет'])('%s — свет в подъезде (первую фразу бот сам даёт как пример)', async (text) => {
  expect((await first(text))?.kind).toBe('stairway_light');
});

describe('уточнение течи', () => {
  it.each([
    ['течёт батарея в комнате', 'pipe_leak.heating'],
    ['течёт стояк горячей воды', 'pipe_leak.gvs'],
    ['капает труба холодной воды', 'pipe_leak.hvs'],
    ['течет труба канализации', 'pipe_leak.sewer'],
    ['течёт кран на кухне', 'pipe_leak'],
    ['течёт стояк', 'pipe_leak'],
    ['течёт батарея и труба горячей воды', 'pipe_leak'],
  ])('%s → %s', (problem, code) => {
    expect(messengerTopic('pipe_leak', problem)).toBe(code);
  });

  it('другие виды неисправности не меняются', () => {
    expect(messengerTopic('no_hot_water', 'нет горячей воды')).toBe('no_hot_water');
  });
});
