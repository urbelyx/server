// Адрес в свободном тексте жителя: квартира, «11-5» (дом 11, кв. 5), другой город, общее место.
import { normalize } from './text.ts';

/** Квартира: «кв 7», «кв.7», «квартира 7». */
export function flatIn(raw: string): { flat: string; match: string } | null {
  const m = raw.match(/(?<![\p{L}])(?:кв|квартир[аеуы]?|кв-р[аеу])\.?\s*№?\s*(\d{1,4}[а-яА-Я]?)(?![\d\p{L}])/u);
  return m ? { flat: m[1]!.toLowerCase(), match: m[0] } : null;
}

/** Только номер квартиры в ответ на вопрос («7», «кв 7»). */
export function bareFlat(raw: string): string | null {
  const n = normalize(raw);
  const m = n.match(/^(?:кв\s*|квартира\s*|номер\s*)?(\d{1,4}[а-я]?)$/u);
  return m ? m[1]! : (flatIn(raw)?.flat ?? null);
}

/** «Горняков 11-5»: если дом с таким номером не нашёлся, читаем как дом 11, квартира 5. */
export function splitHouseFlat(raw: string): { text: string; flat: string } | null {
  const m = raw.match(/(\d{1,4}[а-яА-Я]?)\s*[-/]\s*(\d{1,4})(?!\d)/u);
  if (!m) return null;
  return { text: raw.replace(m[0], `${m[1]} `), flat: m[2]! };
}

/** Общее место — квартира не нужна. */
export const COMMON_PLACE = /подъезд|подвал|чердак|крыш|двор|лестниц|площадк|тамбур|лифт|мусоропровод|общ\p{L}*\s+(?:имуществ|мест)|фасад|улиц/u;

const OTHER_CITIES =
  /(?<![\p{L}])(?:уфа|уфе|уфы|уфу|стерлитамак\p{L}*|салават\p{L}*|нефтекамск\p{L}*|октябрьск\p{L}*|туймаз\p{L}*|белорецк\p{L}*|баймак\p{L}*|учал\p{L}*|магнитогорск\p{L}*|москв\p{L}*|оренбург\p{L}*|челябинск\p{L}*|казан[ьи])(?![\p{L}])/u;

/** Город, явно названный в тексте, которого нет в адресе найденного дома (или домов не нашлось). */
export function otherCity(raw: string, houseAddress: string | null): string | null {
  const m = normalize(raw).match(OTHER_CITIES);
  if (!m) return null;
  return houseAddress && normalize(houseAddress).includes(m[0].slice(0, 4)) ? null : m[0];
}

/** Убрать из текста жителя адрес, квартиру и телефон — остаётся описание неисправности. */
export function stripParts(raw: string, parts: string[], houseTokens: string[]): string {
  let t = raw;
  for (const p of parts) t = t.replace(p, ' ');
  for (const token of houseTokens) {
    const re = new RegExp(`(?:(?:ул|улица|пр|просп|проспект|пер|д|дом|г|город)\\.?\\s*)?(?<![\\p{L}\\d])${escape(token)}\\p{L}{0,3}(?![\\p{L}\\d])`, 'iu');
    t = t.replace(re, ' ');
  }
  return t.replace(OTHER_CITIES_RAW, ' ').replace(/\s+([,.!?])/g, '$1').replace(/^[\s,.;:—-]+|[\s,;:—-]+$/g, '').replace(/\s{2,}/g, ' ').trim();
}

const OTHER_CITIES_RAW = new RegExp(OTHER_CITIES.source, 'giu');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
