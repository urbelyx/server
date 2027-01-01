import type { Queryable } from '../../../db/pool.ts';
import { housesInsideText, housesWithin, searchHouses, streetWordsAmong } from '../repo/houses.ts';
import { houseScope, ownSections } from '../repo/scope.ts';
import { addressTokens, inSections, isUnusedMark, normalizeAddress, SERVICE_SECTION, sectionOf, sectionPatterns, settlementOf } from './address.ts';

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
  const found = await housesFor(db, text);
  if (found.length > 1) return withoutFloor(db, text, found);
  if (found.length > 0) return found;
  // «Ленина 15 у нас течёт»: одиночная буква после номера — предлог, а не литера дома «15у». Литеру пробуем первой.
  const apart = text.replace(/(\d)[\s,.;:]+([а-яё])(?![\p{L}])/giu, '$1 ');
  return apart === text ? found : housesFor(db, apart);
}

const ENDING = '(?:[йм]|ом|ем|ый|ий)';
/** Сразу дальше число без своего «этаж/подъезд»: «Лесная 15 этаж 3». Тогда этаж здесь 3, а 15 — дом. */
const OWN_NUMBER_NEXT = `\\s+\\d+(?!\\d)(?!\\s*-?\\s*${ENDING}?\\s+(?:этаж|подъезд))`;
const numbered = (word: string) => new RegExp(`\\d+(?:\\s*-?\\s*${ENDING})?\\s+${word}\\p{L}*(?!\\p{L})(?!${OWN_NUMBER_NEXT})`, 'giu');
const FLOOR_OR_ENTRANCE = numbered('(?:этаж|подъезд)');
const FLOOR = numbered('этаж');

/**
 * «На 3 этаже, Лесная 15», «Лесная 15, 2 подъезд»: подошли и дом 15, и дом 3. Номер этажа и подъезда — не дом.
 * Убираем его, только когда домов нашлось несколько: в «Лесная 15 подъезд» число — как раз дом.
 */
async function withoutFloor(db: Queryable, text: string, found: HouseInText[]): Promise<HouseInText[]> {
  for (const part of [FLOOR_OR_ENTRANCE, FLOOR]) {
    const left = text.replace(part, ' ');
    const fewer = left === text ? [] : (await housesFor(db, left)).filter((h) => found.some((f) => f.id === h.id));
    if (fewer.length > 0 && fewer.length < found.length) return fewer;
  }
  return found;
}

async function housesFor(db: Queryable, text: string): Promise<HouseInText[]> {
  const tokens = addressTokens(text);
  if (tokens.length === 0) return [];
  // Только свои дома организации: чужие УК, за которые ИРКЦ лишь начисляет плату, жителю не предлагаются.
  const sections = await ownSections(db);
  const found = await housesInsideText(db, tokens, sections ? sectionPatterns(sections) : null);
  const top = found[0]?.tokens.length ?? 0;
  return found.filter((h) => h.tokens.length === top);
}

/**
 * Чужие дома в тексте жителя — когда своих не нашлось: по одной записи на адрес, без «не исп.» и служебных разделов.
 * Нужны, чтобы дать контакты нужной организации. При выключенном запрете бот работает как раньше — пусто.
 */
export async function foreignHousesInText(db: Queryable, text: string): Promise<HouseInText[]> {
  const scope = await houseScope(db);
  const tokens = addressTokens(text);
  if (!scope?.foreignToDispatcher || tokens.length === 0) return [];
  const skip = sectionPatterns(scope.ignored);
  const found = (await housesInsideText(db, tokens, null, 20)).filter((h) =>
    !isUnusedMark(h.addressText) && !SERVICE_SECTION.test(sectionOf(h.addressText)) && !(skip.length > 0 && inSections(h.addressText, skip)));
  const top = found[0]?.tokens.length ?? 0;
  const byAddress = new Map<string, HouseInText>();
  for (const h of found.filter((x) => x.tokens.length === top)) {
    const key = `${settlementOf({ text: h.addressText, settlement: h.settlement })}|${[...h.tokens].sort().join(' ')}`;
    if (!byAddress.has(key)) byAddress.set(key, { id: h.id, addressText: h.addressText, tokens: h.tokens });
  }
  return [...byAddress.values()].slice(0, 5);
}

/** Названия улиц организации, которые встречаются в свободном тексте (любой регистр). */
export async function streetsInText(db: Queryable, text: string): Promise<string[]> {
  const tokens = addressTokens(text).filter((t) => /^[а-я]/.test(t));
  return tokens.length === 0 ? [] : streetWordsAmong(db, tokens.slice(0, 200));
}
