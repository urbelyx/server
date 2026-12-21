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

/** Приветствие в начале фразы («Здравствуйте!», «Добрый день,») — в описание задачи не идёт. */
const GREETING =
  /(?<![\p{L}])(?:здравствуй\p{L}*|здрасьте|здрасте|привет\p{L}*|салам\p{L}*|ассаляму?\s+алейкум|добр(?:ый|ого)\s+(?:день|дня|вечер|вечера)|доброе\s+утро|доброго\s+(?:утра|времени\s+суток))(?![\p{L}])[\s!.,]*/giu;
/** Слова вокруг адреса, которые остаются после него: «пишу по адресу», «адрес:». */
const ADDRESS_WORDS = /(?<![\p{L}])(?:(?:пишу|обращаюсь)\s+)?(?:по|на)\s+адрес[уеа]?(?![\p{L}])|(?<![\p{L}])(?:мой\s+|наш\s+)?адрес(?![\p{L}])\s*[:—-]?/giu;
const PREFIX = '(?:ул|улица|пр|просп|проспект|пер|д|дом|г|город)';

/** Слова дома: название улицы и номер, а также город из адреса дома («г. Сибай»), если житель его написал. */
function houseWordRe(word: string, wholeWord: boolean): RegExp {
  const tail = wholeWord ? '' : '\\p{L}{0,3}';
  return new RegExp(`(?:(?<![\\p{L}\\d])${PREFIX}\\.?\\s*)?(?<![\\p{L}\\d])${escape(word)}${tail}(?![\\p{L}\\d])`, 'iu');
}

/**
 * Убрать из текста жителя адрес, квартиру, телефон и приветствие — остаётся описание неисправности.
 * houseText — адрес найденного дома: слова из него (город) убираются, только если они есть в тексте целиком.
 */
export function stripParts(raw: string, parts: string[], houseTokens: string[], houseText: string | null = null): string {
  let t = raw;
  for (const p of parts) t = t.replace(p, ' ');
  for (const token of houseTokens) t = t.replace(houseWordRe(token, false), ' ');
  if (houseTokens.length > 0) {
    const extra = normalize(houseText).split(' ').filter((w) => w.length >= 4 && /^\p{L}+$/u.test(w) && !houseTokens.includes(w));
    for (const w of extra) t = t.replace(houseWordRe(w, true), ' ');
    t = t.replace(ADDRESS_WORDS, ' ');
  }
  return t
    .replace(GREETING, ' ')
    .replace(OTHER_CITIES_RAW, ' ')
    .replace(/\s+([,.!?:;])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/[,;:]\s*([.!?])/g, '$1')
    .replace(/^[\s,.;:!—-]+|[\s,;:—-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const OTHER_CITIES_RAW = new RegExp(OTHER_CITIES.source, 'giu');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
