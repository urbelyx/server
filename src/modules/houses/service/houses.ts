import type { Queryable } from '../../../db/pool.ts';
import { housesWithin, searchHouses } from '../repo/houses.ts';
import { addressTokens, normalizeAddress } from './address.ts';

export function search(db: Queryable, q: string | undefined, limit: number) {
  const words = q ? normalizeAddress(q).split(' ').filter(Boolean).slice(0, 10) : [];
  return searchHouses(db, words, limit);
}

/**
 * Дом по тексту адреса: подходят дома, все слова которых (улица и номер) есть в адресе.
 * Берётся самый подробный, только если он один такой; иначе дом не определён (null) — без догадок.
 */
export async function resolveHouse(db: Queryable, text: string): Promise<string | null> {
  const tokens = addressTokens(text);
  if (tokens.length === 0) return null;
  const found = await housesWithin(db, tokens);
  const best = found[0];
  if (!best) return null;
  return found[1]?.size === best.size ? null : best.id;
}
