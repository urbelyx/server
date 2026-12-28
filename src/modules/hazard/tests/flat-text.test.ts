// Квартиру записывают по-разному: бот и СТЭК — номером, люди — «кв. 7» или «офис 2». Своё «кв.» добавляется только к номеру.
import { expect, it } from 'vitest';
import { flatText, placeText, whereIs } from '../index.ts';

it('квартира для показа', () => {
  expect(['7', ' 12а ', 'кв. 7', 'Кв 7', 'офис 2', '', null].map(flatText)).toEqual(['кв. 7', 'кв. 12а', 'кв. 7', 'Кв 7', 'офис 2', '', '']);
});

it('место опасности не повторяет «кв.»', () => {
  const place = (premise: string | null) => placeText(whereIs(null, { entrance: '1', premise }));
  expect([place('7'), place('кв. 7'), place('офис 2'), place(null)]).toEqual(['подъезд 1, кв. 7', 'подъезд 1, кв. 7', 'подъезд 1, офис 2', 'подъезд 1']);
});
