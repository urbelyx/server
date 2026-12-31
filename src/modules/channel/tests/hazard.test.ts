import { describe, expect, it } from 'vitest';
import { detectHazard } from '../service/hazard.ts';
import { problemKind } from '../service/problem.ts';
import { normalize } from '../service/text.ts';

const hz = (t: string) => detectHazard(normalize(t));

describe('опасность', () => {
  it.each([
    ['Пахнет газом в подъезде', 'gas'],
    ['в квартире дым, горит проводка', 'fire'],
    ['вода льётся на электрощиток', 'electric_water'],
    ['бабушке плохо, не встаёт', 'medical'],
    ['ребенок заперт в квартире, помогите', 'trapped'],
    ['нечем дышать, угорели', 'carbon_monoxide'],
    ['застряли в лифте, Выдуманная 15', 'lift_trapped'],
    ['соседка застряла в лифте', 'lift_trapped'],
    ['застряли в лифте, помогите', 'trapped'],
  ])('«%s» → %s', (text, kind) => {
    expect(hz(text)).toBe(kind);
  });

  it.each([
    'сверху течёт вода, соседи не открывают',
    'соседи не открывают, капает с потолка',
    'газом не пахнет, просто плита не работает',
    'дым от шашлыков во дворе',
    'горит лампочка в подъезде',
    'взорву этот ЖЭУ',
    'пожар в чате 😂',
    'ул. Пожарского, 5, капает кран',
  ])('ложной тревоги нет: «%s»', (text) => {
    expect(hz(text)).toBeNull();
  });
});

describe('вид неисправности', () => {
  it.each([
    ['течёт батарея', 'pipe_leak'],
    ['нет горячей воды', 'no_hot_water'],
    ['нет воды', 'no_water'],
    ['батареи еле тёплые', 'weak_heating'],
    ['лифт не работает', 'lift_failure'],
    ['топят соседи сверху', 'roof_leak'],
    ['net vody', 'no_water'],
    ['взорвало стояк', 'pipe_leak'],
    ['лопнула батарея', 'pipe_leak'],
    ['не греет отопление', 'no_heating'],
    ['отопление не работает', 'no_heating'],
    ['холодные радиаторы', 'no_heating'],
    ['еле греет отопление', 'weak_heating'],
    ['мокнет потолок', 'roof_leak'],
    ['потолок намок', 'roof_leak'],
    ['промок поталок', 'roof_leak'],
  ])('«%s» → %s', (text, kind) => {
    expect(problemKind(normalize(text))).toBe(kind);
  });

  it.each(['не работает домофон, отопление есть', 'не греет плита, батареи тёплые', 'кран не работает, батареи хорошие', 'вода холодная, отопление есть',
    'раньше отопление не грело, теперь тепло', 'потолок не мокнет', 'промокод на потолок'])('не жалоба на тепло и потолок: «%s»', (text) => {
    expect(problemKind(text)).toBeNull();
  });

  it('«вода уже есть» и счётчик воды — не жалоба', () => {
    expect(problemKind(normalize('вода уже есть'))).toBeNull();
    expect(problemKind(normalize('нет показаний счетчика воды'))).toBeNull();
  });
});
