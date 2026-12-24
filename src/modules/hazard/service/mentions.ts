// Упоминания опасности в словах людей о заявке, которая уже есть: что сказано заново, а что только исправлено.
// Неясно — считаем, что опасность есть: решит человек.
import { detectHazards, withoutDenied, type HazardKind } from './hazard.ts';
import { isSameWord, normalize } from './normalize.ts';
import { placesIn, type DangerPlace } from './place.ts';
import * as w from './mention-words.ts';

/** От самой опасной; «reported» — житель сказал, что опасно, без уточнения. */
export const HAZARD_ORDER: HazardKind[] = [
  'gas', 'carbon_monoxide', 'trapped', 'medical', 'fire', 'collapse', 'electric_water', 'electricity', 'burst', 'explosion', 'falling', 'open_shaft', 'flood',
  'lift_trapped', 'reported',
];

/** О людях: в другой заявке это может быть другой человек. То же — в справочнике core.danger_kinds. */
export const ABOUT_PEOPLE: HazardKind[] = ['trapped', 'medical', 'lift_trapped', 'reported'];

const ordered = (kinds: Iterable<HazardKind>) => {
  const set = new Set(kinds);
  return HAZARD_ORDER.filter((k) => set.has(k));
};

/** Предложения; точка в «кв. 5» предложение не заканчивает. */
const sentencesOf = (text: string) =>
  text.replace(w.SHORT_FORMS, '$1 ').split(/(?<=[.!?;])\s*|\n+/u).filter((s) => normalize(s));

/** Опасности, о которых в предложении сказано, что их больше нет: «запах газа устранён», «утечки газа не обнаружено». */
function finished(sentence: string, all: string): Set<HazardKind> {
  const n = normalize(sentence);
  const over = new Set<HazardKind>();
  if (sentence.includes('?') || w.UNSURE.test(n) || w.AGAIN.test(normalize(all))) return over;
  for (const { kind, noun, absent } of w.FINISHED) {
    if (absent?.test(n)) over.add(kind);
    // Знаки препинания важны: «запах газа, устранили засор» — газ никто не устранял.
    const rest = sentence.split(w.CLAUSES).map((c) => noun.reduce((t, re) => t.replace(re, ' '), normalize(c))).join(' ');
    if (rest.trim() !== sentence.split(w.CLAUSES).map((c) => normalize(c)).join(' ').trim() && !detectHazards(rest).includes(kind as never)) over.add(kind);
  }
  return over;
}

/** Опасность назвали законченной, но в других словах её признак остался: «устранена на 1 этаже, на 3 этаже запах». */
function remaining(sentence: string, over: Set<HazardKind>): HazardKind[] {
  const left = w.FINISHED.filter((f) => over.has(f.kind)).filter(({ noun, absent, sign }) => sentence.split(w.CLAUSES).some((c) => {
    const rest = [...noun, ...(absent ? [absent] : [])].reduce((t, re) => t.replace(re, ' '), normalize(c));
    return sign.test(rest) && !w.SETTLED.test(rest);
  }));
  return left.map((f) => f.kind);
}

/** Виды опасности в предложении. known — о чём по заявке уже говорили: тогда и «снова пахнет» без слова «газ» понятно. */
function kindsIn(sentence: string, all: string, known: HazardKind[]): HazardKind[] {
  const n = normalize(sentence);
  const over = finished(sentence, all);
  // «На 1 этаже не пахнет, на 3 пахнет»: отрицание снимает только свои слова.
  const rest = n.replace(new RegExp(w.DENIED, 'gu'), ' ');
  const present = (w.AGAIN.test(n) && rest === n) || (w.NOW.test(rest) && !w.OTHER_SMELL.test(n));
  const back = present ? known.filter((k) => w.SIGNS[k]?.test(rest)) : [];
  const overAll = new Set(sentencesOf(all).flatMap((s) => [...finished(s, all)]));
  return ordered([...detectHazards(n).filter((k) => !over.has(k)), ...back, ...remaining(sentence, overAll)]);
}

interface Unit {
  text: string;
  kinds: HazardKind[];
}

/** Куски текста, в которых названа опасность: предложение, а если она видна только из соседних — оба вместе, иначе весь текст. */
function unitsOf(text: string, known: HazardKind[]): Unit[] {
  const list = sentencesOf(text);
  const units: Unit[] = list.map((s) => ({ text: s, kinds: kindsIn(s, text, known) }));
  const pairs = list.slice(1).map((s, i): Unit => {
    const alone = new Set([...units[i]!.kinds, ...units[i + 1]!.kinds, ...finished(list[i]!, text), ...finished(s, text)]);
    return { text: `${list[i]!} ${s}`, kinds: detectHazards(normalize(`${list[i]!} ${s}`)).filter((k) => !alone.has(k)) };
  });
  const found = [...units, ...pairs].filter((u) => u.kinds.length);
  const seen = new Set([...found.flatMap((u) => u.kinds), ...list.flatMap((s) => [...finished(s, text)])]);
  const whole = detectHazards(normalize(text)).filter((k) => !seen.has(k));
  return whole.length ? [...found, { text, kinds: whole }] : found;
}

/** Новое сообщение (житель, исполнитель, причина): каждая названная опасность — новое упоминание, даже теми же словами. */
export function saidDangers(text: string, known: HazardKind[] = []): HazardKind[] {
  return ordered(unitsOf(text, known).flatMap((u) => u.kinds));
}

/** Опасность и место, если его назвали. */
export interface Mention {
  kind: HazardKind;
  place: DangerPlace | null;
  /** «Тоже», «ещё и», «теперь»: речь о другом месте, а не о прежнем точнее. */
  also: boolean;
}

/** Где: место из того же предложения. Опасностей и мест несколько — каждой опасности место из её части, иначе оно неизвестно. */
function placesOf(u: Unit, kind: HazardKind): (DangerPlace | null)[] {
  const all = placesIn(u.text);
  if (u.kinds.length === 1 || all.length < 2) return all;
  const own = u.text.split(w.CLAUSES).filter((c) => detectHazards(normalize(c)).includes(kind as never));
  return placesIn(own.join(', '));
}

/** Место отдельной фразой: «Пахнет газом. 3 подъезд, 2 этаж». Предложение о другом («в подвале темно») местом опасности не считается. */
function placeApart(text: string): DangerPlace | null {
  const bare = sentencesOf(text).filter((s) => normalize(s).replace(w.ABOUT_PLACE, ' ').trim().split(/\s+/u).filter(Boolean).length <= 1);
  const places = placesIn(bare.join(', '));
  return places.length === 1 ? places[0]! : null;
}

function mentionsOf(units: Unit[], text: string): Mention[] {
  const apart = placeApart(text);
  const list = units.flatMap((u) => u.kinds.flatMap((kind) => {
    const places = placesOf(u, kind);
    return (places.length ? places : [apart]).map((place): Mention => ({ kind, place, also: w.ALSO.test(normalize(u.text)) }));
  }));
  const seen = new Map(list.map((m) => [JSON.stringify([m.kind, m.place]), m]));
  return [...seen.values()].sort((a, b) => HAZARD_ORDER.indexOf(a.kind) - HAZARD_ORDER.indexOf(b.kind));
}

/** То же, что saidDangers, но с местом: одна опасность в двух местах — два упоминания. */
export const saidMentions = (text: string, known: HazardKind[] = []): Mention[] => mentionsOf(unitsOf(text, known), text);

const worseIn = (text: string | null): string[] => (text ? [...normalize(text).replace(w.NOT_WORSE, ' ').matchAll(w.WORSE)].map((m) => m[0]) : []);

/** По словам стало хуже, чем было: повторное сообщение с ними снова зовёт всех. before — что уже было написано: правка об этом не повторяет. */
export function worsens(text: string | null, before: (string | null)[] = []): boolean {
  const had = before.map(worseIn);
  const times = (list: string[], x: string) => list.filter((y) => y === x).length;
  const now = worseIn(text);
  return now.some((x) => times(now, x) > Math.max(0, ...had.map((h) => times(h, x))));
}

/**
 * Слова без того, чего уже нет: «газом не пахнет» и «запах газа устранили» убраны, остальное на месте. Для правил, которые узнают
 * опасность по теме обращения, — чтобы отрицание они понимали так же.
 */
export function withoutOver(text: string): string {
  const left = sentencesOf(text).map((s) => {
    const over = finished(s, text);
    const gone = w.FINISHED.filter((f) => over.has(f.kind)).flatMap((f) => [...f.noun, ...(f.absent ? [f.absent] : [])]);
    // Запятые важны и здесь: в «запах газа устранили, дверь скрипит» дверь к газу не относится.
    return s.split(w.CLAUSES).map((c) => gone.reduce((t, re) => t.replace(re, ' '), normalize(c))).join(' ');
  });
  return withoutDenied(left.join(' '));
}

/** Говорят о продолжении: «опять пахнет», «запах ещё чувствуется», «снова пахнет газом». Опасность ли это и какая, видно рядом с прежней заявкой. */
export function continuesDanger(text: string): boolean {
  const n = normalize(text);
  return saidDangers(text, HAZARD_ORDER).length > 0 && (w.AGAIN.test(n) || detectHazards(n).length === 0);
}

const wordsOf = (text: string) => normalize(text).split(' ').filter((x) => x.length > 2 || /\d/u.test(x));

/**
 * Правка текста: опасности, о которых сказано заново. Запятые, порядок слов, опечатки и слова в других предложениях — не новость;
 * новые слова в предложении об опасности или ещё одно такое предложение — новость.
 */
function newUnits(before: (string | null)[], after: string | null, known: HazardKind[]): Unit[] {
  const had = new Set(before.flatMap((t) => (t ? saidDangers(t, known) : [])));
  // Прежний текст бывает в двух видах (описание и первый текст): слово из обоих считается один раз.
  const pool: string[] = [];
  for (const t of before) {
    const rest = [...pool];
    for (const x of t ? wordsOf(t) : []) {
      const at = rest.indexOf(x);
      if (at < 0) pool.push(x);
      else rest.splice(at, 1);
    }
  }
  const take = (word: string, same: (a: string, b: string) => boolean): boolean => {
    const at = pool.findIndex((x) => same(x, word));
    if (at < 0) return false;
    pool.splice(at, 1);
    return true;
  };
  // «Снова пахнет» относится и к тому, что было названо в прежнем тексте.
  return unitsOf(after ?? '', ordered([...known, ...had])).flatMap((u) => {
    const added = wordsOf(u.text).filter((x) => !take(x, (a, b) => a === b)).filter((x) => !take(x, isSameWord));
    const kinds = u.kinds.filter((k) => added.length > 0 || !had.has(k));
    return kinds.length ? [{ ...u, kinds }] : [];
  });
}

export const newDangers = (before: (string | null)[], after: string | null, known: HazardKind[] = []): HazardKind[] =>
  ordered(newUnits(before, after, known).flatMap((u) => u.kinds));

/** То же с местом. */
export const newMentions = (before: (string | null)[], after: string | null, known: HazardKind[] = []): Mention[] =>
  mentionsOf(newUnits(before, after, known), after ?? '');
