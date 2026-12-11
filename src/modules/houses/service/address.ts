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
    .replace(/(\d)\s+([а-я])(?![а-я])/g, '$1$2') // «7 а» → «7а»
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
  if (address.street && address.number) return addressTokens(`${address.street} ${address.number}`);
  return addressTokens(address.text, false);
}
