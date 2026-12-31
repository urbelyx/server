import { describe, expect, it } from 'vitest';
import { cleanNote, isPrivate } from '../service/offer-note.ts';

describe('слова диспетчера до принятия: сведений о жителе в них нет', () => {
  it.each(['Позвонить 8 900 000-00-00', 'тел. 2-34-56', 'Капает кран, кв. 15', 'кв15', 'Квартира № 7, кран', 'в квартире 12 нет света', 'кв-ра 3'])('не принимаем: %s', (text) => {
    expect(isPrivate(text)).toBe(true);
    expect(() => cleanNote(text)).toThrowError(expect.objectContaining({ code: 'private_in_note' }));
  });

  it.each(['Капает кран на кухне, нужна прокладка 1/2', 'Подъезд 2, 5 этаж: не горит лампа', 'Труба 110 мм, взять 2 муфты', 'Замок в подвале, ключ у мастера', 'Нет воды в двух квартирах'])('принимаем: %s', (text) => {
    expect(cleanNote(`  ${text} `)).toBe(text);
  });

  it('пусто — значит нет', () => expect(cleanNote('   ')).toBeNull());
});
