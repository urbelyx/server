// Квартиру записывают по-разному: бот и СТЭК — номером, люди — «кв. 7» или «офис 2». Своё «кв.» добавляется только к номеру.
import { expect, it } from 'vitest';
import { flatText, placeText, placesIn, samePlace, whereIs } from '../index.ts';

it('квартира для показа', () => {
  expect(['7', ' 12а ', 'кв. 7', 'Кв 7', 'офис 2', '', null].map(flatText)).toEqual(['кв. 7', 'кв. 12а', 'кв. 7', 'Кв 7', 'офис 2', '', '']);
});

it('место опасности не повторяет «кв.»', () => {
  const place = (premise: string | null) => placeText(whereIs(null, { entrance: '1', premise }));
  expect([place('7'), place('кв. 7'), place('офис 2'), place(null)]).toEqual(['подъезд 1, кв. 7', 'подъезд 1, кв. 7', 'подъезд 1, офис 2', 'подъезд 1']);
});

it('квартира и подъезд из адреса заявки совпадают со словами жителя, как бы их ни записали', () => {
  const at = (premise: string | null, entrance: string | null = null) => whereIs(null, { entrance, premise });
  for (const p of ['7', 'кв. 7', 'Кв7', 'кв.7', 'квартира №7', ' 7 ']) expect(samePlace(at(p), placesIn('пахнет газом в квартире 7')[0]!), p).toBe(true);
  for (const p of ['12а', '12 А', 'кв. 12-а', 'кв. 12А']) expect(at(p)?.premise, p).toBe('12а');
  for (const p of ['8', 'кв. 77', 'офис 7', '7а', '7/1']) expect(samePlace(at(p), at('7')), p).toBe(false);
  for (const e of ['3', '3 подъезд', 'подъезд №3']) expect(samePlace(at(null, e), placesIn('дым в 3 подъезде')[0]!), e).toBe(true);
});
