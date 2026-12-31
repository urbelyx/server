// Где опасность: подъезд, этаж, квартира, место в доме — только то, что названо словами. По месту видно, говорят снова о том же
// или о другом. Не названо — место неизвестно: угадывать его нельзя.
import { normalize } from './normalize.ts';

/** Место без номера: stairs — «в подъезде», flat — у себя в квартире, house — по всему дому. */
export type Spot = 'basement' | 'attic' | 'roof' | 'yard' | 'boiler' | 'switchboard' | 'lift' | 'stairs' | 'neighbours' | 'flat' | 'house';

export interface DangerPlace {
  entrance: string | null;
  floor: string | null;
  premise: string | null;
  spot: Spot | null;
}

type Field = 'entrance' | 'floor' | 'premise';
const NOWHERE: DangerPlace = { entrance: null, floor: null, premise: null, spot: null };

const KEYWORDS: [Field, RegExp][] = [
  ['entrance', /^п[оа]д[ъьо]?[еэи]?з[дт](?:а|е|у|ом|ы|ах|ов|ами)?$/u],
  ['floor', /^(?:этаж(?:а|е|у|ом|ах|и|ей|ами)?|эт|этж)$/u],
  ['premise', /^(?:квартир(?:а|е|у|ы|ой|ах|ами)?|кв|кварт)$/u],
];
const NUMBER = /^\d{1,3}(?:[-/]\d{1,3})?\p{L}?$/u;
/** «3-й», «5-ом»: после приведения окончание стоит отдельно. */
const ENDING = /^(?:й|ый|ий|ой|ом|ем|м|го|ого|его|я|ая|ю|ую|е|ые|х|ых|их|номер)$/u;
const ORDINAL = /^(перв|втор|трет|четверт|пят|шест|седьм|восьм|девят|десят)(?:ый|ий|ой|ом|ем|ьем|ого|ьего|ую|ью|ая|ья|ых|ьих|ые|ьи)$/u;
const ORDINALS = ['перв', 'втор', 'трет', 'четверт', 'пят', 'шест', 'седьм', 'восьм', 'девят', 'десят'];

const B = '(?<![\\p{L}])';
const E = '(?![\\p{L}])';
/** Места, которые в доме одни или говорят сами за себя. */
const SPOTS: [Spot, RegExp][] = [
  ['basement', new RegExp(`${B}(?:подвал(?:а|е|у|ом|ы|ах)?|подпол(?:е|ье|ья)?|цокол\\p{L}*)${E}`, 'gu')],
  ['attic', new RegExp(`${B}(?:чердак(?:а|е|у|ом)?|техэтаж\\p{L}*|технический этаж)${E}`, 'gu')],
  ['roof', new RegExp(`${B}(?:крыш(?:а|и|е|у|ей)|кровл(?:я|и|е|ю|ей))${E}`, 'gu')],
  ['boiler', new RegExp(`${B}(?:теплоузел|теплоузле|теплоузла|теплопункт\\p{L}*|бойлерн\\p{L}*|котельн\\p{L}*)${E}`, 'gu')],
  ['switchboard', new RegExp(`${B}(?:электро)?щитов(?:ая|ой|ую)${E}`, 'gu')],
  ['lift', new RegExp(`${B}лифт(?:а|е|у|ом)?${E}`, 'gu')],
  ['house', new RegExp(`${B}(?:весь дом|во всем доме|по всему дому|во всех подъездах|на всех этажах)${E}`, 'gu')],
  ['yard', new RegExp(`${B}(?:двор(?:а|е|у|ом)?|на улице|с улицы|(?:возле|около|перед|за|у)\\s+(?:дома|домом|подъезда|подъездом))${E}`, 'gu')],
];
/** Слабые указания: годятся, только если ничего точнее не сказано. */
const WEAK: [Spot, RegExp][] = [
  ['neighbours', new RegExp(`${B}(?:у|от|к)\\s+сосед\\p{L}*`, 'u')],
  ['stairs', new RegExp(`${B}(?:п[оа]д[ъьо]?[еэи]?зд(?:а|е|у|ом)?|тамбур\\p{L}*|на лестни\\p{L}*|лестничн\\p{L}*|на площадке)${E}`, 'u')],
  ['flat', new RegExp(`${B}(?:в квартире|у (?:меня|нас) дома|на кухне|в ванной|в туалете|в комнате|на балконе|на лоджии)${E}`, 'u')],
];
/** «В подвале и на чердаке», «в 3 подъезде и в подвале» — места разные. */
const JOINS = /^(?:и|также|тоже|еще|плюс)$/u;

interface Token {
  text: string;
  at: number;
  /** Число: само или словом («втором»). */
  value: string | null;
}

function tokensOf(normalized: string): Token[] {
  // «№» после приведения — латинские «no».
  const split = normalized.replace(/(?<![\p{L}\p{N}])no\s*(?=\d)/gu, '').replace(/(\d)(?=п[оа]д[ъь]?езд|этаж|эт(?!\p{L})|кв(?!\p{L}|\p{N}))/gu, '$1 ').replace(/(?<=(?<![\p{L}])(?:кв|эт|подъезд|этаж))(\d)/gu, ' $1');
  let at = 0;
  return split.split(' ').filter(Boolean).map((text) => {
    const ordinal = ORDINAL.exec(text)?.[1];
    const value = NUMBER.test(text) ? text : ordinal ? String(ORDINALS.indexOf(ordinal) + 1) : null;
    const token = { text, at, value };
    at += text.length + 1;
    return token;
  });
}

/** Индекс числа вплотную перед словом («3-й подъезд») или после него («подъезд № 3»). */
function neighbour(tokens: Token[], from: number, step: 1 | -1): number | null {
  let i = from + step;
  while (tokens[i] && ENDING.test(tokens[i]!.text)) i += step;
  return tokens[i]?.value ? i : null;
}

interface Item {
  at: number;
  field: Field;
  values: string[];
}

/**
 * Какое число к какому слову: «3 подъезд 5 этаж кв 45» и «подъезд 3 этаж 5 кв 45». Каждое число — одному слову, без числа остаётся
 * как можно меньше слов; поровну — решает последнее слово: есть число после него, значит, и у остальных номер стоит после.
 */
function choose(tokens: Token[], words: number[]): (number | null)[] {
  const after = words.map((w) => neighbour(tokens, w, 1));
  const before = words.map((w) => neighbour(tokens, w, -1));
  const like = after.at(-1) != null ? 1 : -1;
  let states = [{ score: 0, used: -1, picks: [] as (number | null)[] }];
  words.forEach((_, i) => {
    const next = states.flatMap((s) => [
      { score: s.score, used: s.used, picks: [...s.picks, null] },
      ...(before[i] != null && before[i] !== s.used ? [{ score: s.score + 10 - like, used: s.used, picks: [...s.picks, before[i]!] }] : []),
      ...(after[i] != null ? [{ score: s.score + 10 + like, used: after[i]!, picks: [...s.picks, after[i]!] }] : []),
    ]);
    const best = new Map<number, (typeof next)[number]>();
    for (const s of next) if (s.score > (best.get(s.used)?.score ?? -1)) best.set(s.used, s);
    states = [...best.values()];
  });
  return states.reduce((a, b) => (b.score > a.score ? b : a)).picks;
}

/** «1 и 3 подъезд», «подъезды 1, 2 и 3», «с 3 по 5 этаж». */
function listOf(tokens: Token[], word: number, pick: number, taken: Set<number>): { values: string[]; range: boolean } {
  const step = pick < word ? -1 : 1;
  const found = [pick];
  let [i, joined, range] = [pick + step, false, false];
  for (; tokens[i]; i += step) {
    const t = tokens[i]!;
    if (ENDING.test(t.text)) continue;
    if (['и', 'или', 'по', 'до'].includes(t.text)) {
      joined = true;
      range ||= t.text === 'по' || t.text === 'до';
    } else if (t.value && !taken.has(i) && found.length < 6) found.push(i);
    else break;
  }
  const values = (joined ? found : [pick]).sort((a, b) => a - b).map((n) => tokens[n]!.value!);
  return { values: [...new Set(values)], range: range && values.length === 2 };
}

function itemsOf(tokens: Token[]): Item[] {
  const words = tokens.flatMap((t, i) => {
    const field = KEYWORDS.find(([, re]) => re.test(t.text))?.[0];
    return field ? [{ i, field }] : [];
  }).slice(0, 12);
  if (!words.length) return [];
  const picks = choose(tokens, words.map((w) => w.i));
  const taken = new Set(picks.filter((p): p is number => p !== null));
  return words.flatMap(({ i, field }, n) => {
    if (picks[n] == null) return [];
    const { values, range } = listOf(tokens, i, picks[n]!, taken);
    // Соседние этажи одного подъезда — одно место; подъезды и квартиры — разные.
    const list = field === 'floor' && values.length > 1 ? [values.join(range ? '-' : ',').slice(0, 10)] : values;
    return [{ at: tokens[Math.min(i, picks[n]!)]!.at, field, values: list }];
  });
}

/** Все места, названные в словах, по порядку. «В 3 подъезде на 2 этаже» — одно место, «в 1 и 3 подъезде» — два. */
export function placesIn(text: string): DangerPlace[] {
  const n = normalize(text);
  const tokens = tokensOf(n);
  const joined = tokens.map((t) => t.text).join(' ');
  const spots = SPOTS.flatMap(([spot, re]) => [...joined.matchAll(re)].map((m) => ({ at: m.index, spot })));
  const all = [...itemsOf(tokens), ...spots].sort((a, b) => a.at - b.at);
  const places: DangerPlace[] = [];
  // Подъезд, унаследованный от прежнего места («в 3 подъезде на 2 этаже и на 5 этаже»), уступает названному прямо.
  let inherited = false;
  const start = (p: Partial<DangerPlace>, soft = false) => { places.push({ ...NOWHERE, ...p }); inherited = soft; };
  for (const item of all) {
    const last = places.at(-1);
    if ('spot' in item) {
      const apart = last && (last.spot !== null || JOINS.test(wordBefore(tokens, item.at)));
      if (!last || (apart && last.spot !== item.spot)) start({ spot: item.spot });
      else last.spot = item.spot;
      continue;
    }
    for (const value of item.values) {
      const now = places.at(-1);
      const free = now && (now[item.field] === null || now[item.field] === value || (item.field === 'entrance' && inherited));
      // «В 3 подъезде и на 5 этаже» — одно место, «в 3 подъезде и в 45 квартире» — два.
      const apart = now?.spot || (item.field === 'entrance' && now?.premise) || (item.field === 'premise' && now?.entrance);
      const split = apart && JOINS.test(wordBefore(tokens, item.at));
      if (now && free && !split) {
        now[item.field] = value;
        if (item.field === 'entrance') inherited = false;
      } else if (item.field === 'floor' && now?.entrance && !split) start({ entrance: now.entrance, floor: value }, true);
      else start({ [item.field]: value });
    }
  }
  if (places.length) return distinct(places);
  const weak = WEAK.find(([, re]) => re.test(joined));
  return weak ? [{ ...NOWHERE, spot: weak[0] }] : [];
}

/** Слово перед местом, не считая предлога: «и в подвале» → «и». */
function wordBefore(tokens: Token[], at: number): string {
  let i = tokens.findIndex((t) => t.at >= at) - 1;
  while (i >= 0 && /^(?:в|во|на|с|со|у|из|от)$/u.test(tokens[i]!.text)) i -= 1;
  return tokens[i]?.text ?? '';
}

const key = (p: DangerPlace) => `${p.entrance}|${p.floor}|${p.premise}|${p.spot}`;
const distinct = (list: DangerPlace[]) => [...new Map(list.map((p) => [key(p), p])).values()];

const FIELDS: Field[] = ['entrance', 'floor', 'premise'];
/** Названо заведомо разное: «3 подъезд» и «5 подъезд», «подвал» и «крыша». */
const conflict = (a: DangerPlace, b: DangerPlace) =>
  FIELDS.some((f) => a[f] !== null && b[f] !== null && a[f] !== b[f]) || (a.spot !== null && b.spot !== null && a.spot !== b.spot);
/** То же, когда место могли и не назвать: тогда разным оно не считается, решает человек. */
export const apart = (a: DangerPlace | null, b: DangerPlace | null): boolean => a !== null && b !== null && conflict(a, b);

/** same — о том же месте, finer — то же место названо точнее, other — другое или неясно: решит человек. */
export type Relation = 'same' | 'finer' | 'other';

/** Как новое место относится к уже названному в этой же заявке. Прежде место не называли — его уточнили. */
export function relationOf(before: DangerPlace | null, now: DangerPlace): Relation {
  if (!before) return 'finer';
  const was = (before.spot === 'stairs' && now.entrance) || (before.spot === 'flat' && now.premise) ? { ...before, spot: null } : before;
  const is = (now.spot === 'stairs' && was.entrance) || (now.spot === 'flat' && was.premise) ? { ...now, spot: null } : now;
  if (conflict(was, is)) return 'other';
  const [had, has] = [filled(was), filled(is)];
  if (has.every((f) => had.includes(f))) return 'same';
  // Подъезд, потом этаж — уточнение. Из квартиры в подъезд или в подвал — уже шире: опасность могла распространиться.
  const within = !was.premise && !was.spot && !is.spot;
  return had.every((f) => has.includes(f)) || within ? 'finer' : 'other';
}

const filled = (p: DangerPlace) => (['entrance', 'floor', 'premise', 'spot'] as const).filter((f) => p[f] !== null);

/** Прежнее место вместе с уточнением. */
export function merged(before: DangerPlace | null, now: DangerPlace): DangerPlace {
  const all = { ...NOWHERE, ...(before ?? {}) };
  for (const f of FIELDS) all[f] = now[f] ?? all[f];
  const named = (all.spot === 'stairs' && all.entrance) || (all.spot === 'flat' && all.premise);
  all.spot = now.spot && !(now.spot === 'stairs' && all.entrance) ? now.spot : named ? null : all.spot;
  return all;
}

/** Такое место в доме одно. */
const SINGLE: (Spot | null)[] = ['basement', 'attic', 'roof', 'boiler', 'house'];

/** Точно то же место того же дома. Не названо, без номера или что-то не сходится — нет: при сомнении зовём всех. */
export function samePlace(a: DangerPlace | null, b: DangerPlace | null): boolean {
  if (!a || !b || conflict(a, b) || a.spot === 'neighbours' || b.spot === 'neighbours') return false;
  // Квартира и подъезд, подвал и подъезд — места разные, даже если подъезд один.
  if (a.premise !== b.premise || (a.spot ?? 'stairs') !== (b.spot ?? 'stairs')) return false;
  if (a.premise !== null) return true;
  return a.entrance === b.entrance && (a.entrance !== null || SINGLE.includes(a.spot));
}

/** «Кв. 7», «квартира №7», «7» — одна квартира: в адресе заявки пишут по-разному, а в словах место — голый номер. «Офис 2» остаётся как есть. */
function numberOnly(value: string | null | undefined, field: 'entrance' | 'premise'): string | null {
  const text = value?.trim().toLowerCase() || null;
  if (!text) return null;
  const words = normalize(text.replace('№', ' ')).replace(/(\p{L})(?=\d)/gu, '$1 ').split(' ').filter((x) => !KEYWORDS.some(([f, re]) => f === field && re.test(x)));
  const bare = words.join('');
  return NUMBER.test(bare) ? bare : text;
}

/** Где это, если считать и адрес заявки: место не назвали или «у себя» — квартира заявителя, «в подъезде» — его подъезд. */
export function whereIs(said: DangerPlace | null, address: { entrance?: string | null; premise?: string | null }): DangerPlace | null {
  const home = { entrance: numberOnly(address.entrance, 'entrance'), premise: numberOnly(address.premise, 'premise') };
  if (!said || (said.spot === 'flat' && !said.premise)) return home.entrance || home.premise ? { ...NOWHERE, ...home } : said;
  const inside = (said.spot === 'stairs' || said.spot === 'lift') && !said.entrance;
  return inside ? { ...said, entrance: home.entrance } : said;
}

const TITLE: Record<Spot, string> = {
  basement: 'подвал', attic: 'чердак', roof: 'крыша', yard: 'возле дома', boiler: 'теплоузел', switchboard: 'щитовая', lift: 'лифт', stairs: 'подъезд',
  neighbours: 'у соседей', flat: 'в квартире', house: 'по всему дому',
};

/** Квартира для показа. Приходит и голый номер («7»), и «кв. 7», и «офис 2»: своё «кв.» — только к номеру. Так же в панели и приложении. */
export function flatText(premise: string | null | undefined): string {
  const p = premise?.trim() ?? '';
  return /^\d/.test(p) ? `кв. ${p}` : p;
}

/** «Подъезд 3, этаж 5» — для карточки сигнала. */
export function placeText(p: DangerPlace | null): string | null {
  if (!p) return null;
  const parts = [
    p.spot && !(p.spot === 'stairs' && p.entrance) ? TITLE[p.spot] : null, p.entrance && `подъезд ${p.entrance}`, p.floor && `этаж ${p.floor}`, flatText(p.premise),
  ];
  return parts.filter(Boolean).join(', ') || null;
}
