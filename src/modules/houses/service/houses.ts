import type { Queryable } from '../../../db/pool.ts';
import { housesContaining, housesInsideText, housesWithin, searchHouses } from '../repo/houses.ts';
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

export interface HouseInText {
  id: string;
  addressText: string;
  /** Слова дома (улица, номер), которые нашлись в тексте. */
  tokens: string[];
}

/**
 * Дома, адрес которых целиком есть в свободном тексте жителя («Ленина 15 кв 7, течёт труба»).
 * Самые подробные первыми; если подробнейших несколько — решает житель (бот покажет варианты).
 */
export async function housesInText(db: Queryable, text: string): Promise<HouseInText[]> {
  const tokens = addressTokens(text);
  if (tokens.length === 0) return [];
  const found = await housesInsideText(db, tokens);
  const top = found[0]?.tokens.length ?? 0;
  return found.filter((h) => h.tokens.length === top);
}

/**
 * Дом по короткой подписи («Улица, 12/1»): сначала как адрес обращения, иначе дом, в адресе которого есть
 * все слова подписи (подпись короче адреса реестра). Только если такой дом один — иначе null, без догадок.
 */
export async function houseForLabel(db: Queryable, label: string): Promise<string | null> {
  const direct = await resolveHouse(db, label);
  if (direct) return direct;
  const tokens = addressTokens(label);
  if (tokens.length < 2) return null;
  const found = await housesContaining(db, tokens);
  return found.length === 1 ? found[0]!.id : null;
}
