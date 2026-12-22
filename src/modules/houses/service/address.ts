// Разбор адреса для поиска дома: без регистра, «ё», знаков и сокращений вида «ул.», «д.», «г.».

const STOP = new Set([
  'г', 'гор', 'город', 'ул', 'улица', 'д', 'дом', 'пр', 'пр-т', 'пр-кт', 'просп', 'проспект', 'пер', 'переулок',
  'б-р', 'бул', 'бульвар', 'пл', 'площадь', 'ш', 'шоссе', 'мкр', 'мкрн', 'микрорайон', 'тер', 'наб', 'набережная',
  'проезд', 'туп', 'тупик', 'рб', 'респ', 'республика', 'р-н', 'район',
]);
/** После этих слов идёт номер квартиры, подъезда или этажа — к дому не относится. */
const INSIDE = new Set(['кв', 'квартира', 'ком', 'комната', 'пом', 'помещение', 'под', 'подъезд', 'п', 'эт', 'этаж', 'оф', 'офис']);
/** Вид населённого пункта: следующее слово — его название. В звонках его часто не пишут. */
const CITY = new Set(['г', 'гор', 'город', 'с', 'село', 'пос', 'поселок', 'пгт', 'дер', 'деревня', 'х', 'хутор', 'снт']);

/** Нормализованная строка адреса: для поиска по началу слов. */
export function normalizeAddress(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replace(/[.,;:"'«»()№#]/g, ' ')
    .replace(/(\d)\s*-?\s*([а-я])(?![а-я])/g, '$1$2') // «7 а», «17-а» → «7а», «17а»
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Слова адреса, которые указывают на дом: без сокращений, без квартиры и подъезда.
 * withCity = false убирает название города после «г.» — в звонках город часто не пишут.
 */
export function addressTokens(text: string, withCity = true): string[] {
  const words = normalizeAddress(text).split(' ').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (INSIDE.has(w)) {
      i++;
      continue;
    }
    if (!withCity && CITY.has(w)) {
      i++;
      continue;
    }
    if (!STOP.has(w)) out.push(w);
  }
  return [...new Set(out)];
}

/** Слова дома для справочника: по частям (улица и номер), если они есть, иначе по строке без города. */
export function houseTokens(address: { text: string; street?: string | null; number?: string | null }): string[] {
  if (address.street && address.number) return addressTokens(`${address.street} ${fullNumber(address.number, address.text)}`);
  return addressTokens(address.text, false);
}

/**
 * Номер дома с корпусом или литерой: учётная система пишет «8» в поле номера, а «8/1» или «53а» — только в тексте адреса.
 * Без этого «8» и «8/1» (сверка 21.12: 59 домов), «53» и «53а» (сверка 22.12: 11 групп) получают одинаковые слова и путаются.
 * Пробелы вокруг дроби убираются («24 /1» = «24/1», сверка 22.12).
 * Берётся последнее упоминание в тексте: номер дома стоит в конце, а улица может начинаться с числа («8 Марта»).
 */
function fullNumber(number: string, text: string): string {
  const norm = normalizeAddress(text).replace(/ *\/ */g, '/');
  // Номер после «д.» в тексте главнее поля: поле бывает неполным («6» при «д.62», разбор 22.12).
  const byHouse = [...norm.matchAll(/(?:^| )д (\d+(?:\/\d+(?:[а-я](?![а-я]))?|[а-я](?![а-я]))?)(?![\d/])/gu)];
  if (byHouse.length > 0) return byHouse[byHouse.length - 1]![1]!;
  const n = normalizeAddress(number);
  if (n.includes('/') || /\d[а-я]$/.test(n)) return number;
  const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![\\p{L}\\d/])${esc}(?:/\\d+(?:[а-я](?![а-я]))?|[а-я](?![а-я]))(?![\\d/])`, 'gu');
  const found = [...norm.matchAll(re)];
  return found.length > 0 ? found[found.length - 1]![0] : number;
}

/**
 * Пометка учётной системы «не исп.», «не испол», «не испс»: объект дома больше не используется.
 * Сюда же «снесен» и опечатка «не изп» (разбор 22.12).
 * Бывает слитно с номером: «д.13не исп с 01.05.2015» (сверка 22.12: так у большинства из 192).
 */
export function isUnusedMark(text: string): boolean {
  const t = normalizeAddress(text);
  return /(^|[ \d])не ?и[сз]п(ол\S*|с\S*)?( |$)/.test(t) || /(^|[ \d])снесен/.test(t);
}

/** Служебные разделы учётной системы в начале адреса, а не населённые пункты («Мусор, Булякова ул, д.1»). */
export const SERVICE_SECTION = /^(мусор|буфер|закрыт\S*)( |$)/;
const NOT_PLACE = /^(район|участок|рн|р-н|мусор|буфер|закрыт\S*)( |$)/;

/**
 * Населённый пункт дома для сверки дублей: поле учётной системы или первая часть адреса до запятой,
 * если это не «Район…», «Участок…» и не сама улица. Пусто — основной город организации.
 */
export function settlementOf(address: { text: string; settlement?: string | null; street?: string | null }): string {
  if (address.settlement) return normalizeAddress(address.settlement);
  const first = normalizeAddress(address.text.split(',')[0] ?? '');
  const street = address.street ? normalizeAddress(address.street) : '';
  if (!first || NOT_PLACE.test(first) || first === street || /\d/.test(first)) return '';
  return first.split(' ').filter((w) => !CITY.has(w)).join(' ');
}

/** Начало адреса объекта до первой запятой, как его сравнивает выбор своих домов. */
export function sectionOf(text: string): string {
  return (text.split(',')[0] ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Образцы своих разделов: «Район 1» подходит к «Район 1» и «Район 1 ООО …», но не к «Район 10».
 * Регулярные выражения — одни и те же для базы (house_scope) и для плана склейки.
 */
export function sectionPatterns(sections: string[]): string[] {
  return sections.map((s) => `^${sectionOf(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`);
}

export function inSections(text: string, patterns: string[] | null): boolean {
  return !patterns || patterns.some((p) => new RegExp(p).test(sectionOf(text)));
}
