// Слова сообщения с понятиями и поиск понятий рядом. Отрицание относится к своему слову: «не искрит, но дымит» — дым есть.
import { conceptsOf, type Concept } from './lexicon.ts';
import { normalize } from './normalize.ts';
import { AGAIN, LONG_AGO_FIRST, LONG_AGO_LAST, NOW, SHORT_FORMS, STILL_HERE, UNSURE } from './mention-words.ts';

interface Word {
  text: string;
  concepts: ReadonlySet<Concept>;
  /** Номер части предложения: знаки препинания отделяют одно событие от другого. */
  clause: number;
  /** Сказано, что этого нет. */
  denied: boolean;
}

const NOT = new Set(['не', 'нет', 'нету', 'без', 'ни', 'никто', 'никакого', 'никакой', 'никаких']);
/** Между «не» и словом: «не очень пахнет», «без запаха газа». */
const BETWEEN = /^(?:очень|сильно|так|уже|больше|совсем|запаха|запах|никакого|никто|было|был|и|там|может|могу|могут|можем|мог|могла)$/u;
/** После слова: «дыма нет», «утечка не обнаружена», «задымления нет». */
const ABSENT = /^(?:нет|нету|отсутству\p{L}*|никакого|прошел|прошла|прошло|исчез\p{L}*|пропал\p{L}*|выветрил\p{L}*)$/u;
const NOT_FOUND = /^(?:обнаруж|выявл|найден|подтвер|было|видно|чувству|мо[гж])/u;
const MARKS = /[,;:()!?.\n«»"—–]+|\s-\s/u;
/** Новая часть предложения отодвигает слова друг от друга на столько. */
const CLAUSE_GAP = 2;

const NOTHING: ReadonlySet<Concept> = new Set();
/** Сделанное: «обрыв ликвидирован», «сосульки сбили». Просьба («устраните», «потушите») сюда не относится. */
const OVER = /(?<!(?<![\p{L}])не\s)(?<![\p{L}])(?:устран|ликвид|потуш|залат|завар|почин|отремонт|замен|восстан|исправ|закреп|прекра|освобо|вызвол|сби|запуст|натян|протян|подтян|поправ|убра|огороди|закры|очист)\p{L}{0,6}(?:л|ли|ла|ло|лен[аоы]?|нен[аоы]?|ен[аоы]?|ан[аоы]?|щен[аоы]?|ит[аоы]?)(?![\p{L}])/u;
const JUST_OVER = /^(?:(?:уже|все|всё|сами|мы|вчера|сегодня|утром|сразу|полностью|быстро|спасибо|был[аои]?|мастер|слесар[ья]|его|ее|их)\s+)*\p{L}+(?:\s+(?:спасибо|сами|полностью|вчера|сегодня|утром))*$/u;
const isOver = (clause: string): boolean => OVER.test(clause) && !AGAIN.test(clause) && !UNSURE.test(clause) && !NOW.test(clause);

/** Прорыв давний или в другом городе; о том, что могло остаться опасным («год назад украли крышку люка»), это не говорит. */
const RUPTURE: Concept[] = ['ruptured', 'strongFlow'];
const isAny = (word: string | undefined, concepts: Concept[]): boolean => word !== undefined && concepts.some((c) => conceptsOf(word).has(c));

/**
 * Какие слова части рассказывают о давнем прорыве: время стоит вплотную к нему, между ними разве что труба («год назад трубу прорвало»).
 * «В прошлом году обещали ремонт прорвало стояк» — авария сейчас.
 */
function oldRuptures(words: string[]): number[] {
  const clause = words.join(' ');
  const [first, last] = [LONG_AGO_FIRST.exec(clause), LONG_AGO_LAST.exec(clause)];
  const from = (at: number, step: 1 | -1): number[] => {
    let i = at;
    while (Math.abs(i - at) < 2 && isAny(words[i], ['pipe', 'hot']) && !isAny(words[i], RUPTURE)) i += step;
    return isAny(words[i], RUPTURE) ? [i] : [];
  };
  return [
    ...(first ? from(first[0].split(' ').length, 1) : []),
    ...(last ? from(clause.slice(0, last.index).split(' ').filter(Boolean).length - 1, -1) : []),
  ];
}
/** «Поток воды слабый», «с маленьким давлением»: напор назвали, чтобы сказать, что его мало. */
const PRESSURE = /^(?:напор|давлен|поток|стру[яеий])/u;
const WEAK = /^(?:слаб|маленьк|низк|небольш|тонк)/u;
const isWeakFlow = (words: string[], i: number): boolean => PRESSURE.test(words[i]!) && [i - 2, i - 1, i + 1, i + 2].some((j) => WEAK.test(words[j] ?? ''));

const isRepeated = (clauses: string[]): boolean => clauses.some((c) => AGAIN.test(c) || STILL_HERE.test(c));
const clausesOf = (text: string): string[] => text.replace(SHORT_FORMS, '$1 ').split(MARKS).map(normalize).filter(Boolean);

/** Текст без рассказа о давнем прорыве: «год назад прорвало трубу, в подъезде темно» — о подъезде. */
export function withoutOldRuptures(text: string): string {
  const clauses = clausesOf(text);
  if (isRepeated(clauses)) return text;
  const kept = clauses.filter((c) => oldRuptures(c.split(' ')).length === 0);
  return kept.length === clauses.length ? text : kept.join(', ');
}

export class Words {
  readonly list: Word[];

  constructor(text: string) {
    const clauses = clausesOf(text);
    const over = clauses.map(isOver);
    // «Прорвало трубу, уже починили»: сделанное сказано о предыдущем.
    clauses.forEach((c, i) => { if (i > 0 && over[i] && JUST_OVER.test(c)) over[i - 1] ||= !NOW.test(clauses[i - 1]!); });
    const repeated = isRepeated(clauses);
    this.list = clauses.flatMap((c, clause) => {
      const words = c.split(' ');
      const old = repeated ? [] : oldRuptures(words);
      return words.map((w, i): Word => ({ text: w, concepts: over[clause] || old.includes(i) || isWeakFlow(words, i) ? NOTHING : conceptsOf(w), clause, denied: deniedAt(words, i) }));
    });
  }

  /** Есть хотя бы одно из понятий, и без отрицания. */
  has = (...concepts: Concept[]): boolean => this.at(concepts).length > 0;

  /** Есть слово, про которое сказано «не»: «не двигается», «не отвечает», «без крышки». */
  hasNo = (...concepts: Concept[]): boolean => this.at(concepts, true).length > 0;

  /** Назвали хотя бы одно, пусть и с отрицанием рядом: «запаха из колодца нет, но он открыт». */
  names = (...concepts: Concept[]): boolean => this.has(...concepts) || this.hasNo(...concepts);

  /** Понятия рядом, в любом порядке, не дальше within слов. */
  near = (a: Concept[], b: Concept[], within = 6): boolean => this.pair(this.at(a), this.at(b), within);

  /** a и отрицаемое b: «лежит и не двигается», «люк без крышки». */
  nearNo = (a: Concept[], b: Concept[], within = 6): boolean => this.pair(this.at(a), this.at(b, true), within);

  /** b стоит после предлога: «течёт на щиток», «капает из люстры». */
  into = (a: Concept[], b: Concept[], within = 8): boolean =>
    this.pair(this.at(a), this.at(b).filter((i) => [1, 2, 3].some((n) => /^(?:на|в|во|по|из|с|со|через|под|около|возле|у|внутри|прямо)$/u.test(this.list[i - n]?.text ?? ''))), within);

  private at(concepts: Concept[], denied = false): number[] {
    return this.list.flatMap((w, i) => (w.denied === denied && concepts.some((c) => w.concepts.has(c)) ? [i] : []));
  }

  private pair(a: number[], b: number[], within: number): boolean {
    return a.some((i) => b.some((j) => i !== j
      && Math.abs(i - j) + (this.list[i]!.clause === this.list[j]!.clause ? 0 : CLAUSE_GAP) <= within));
  }
}

function deniedAt(words: string[], i: number): boolean {
  let at = i - 1;
  while (at >= 0 && i - at <= 3 && BETWEEN.test(words[at]!) && !NOT.has(words[at]!)) at -= 1;
  if (at >= 0 && NOT.has(words[at]!)) return true;
  if (/^(?:запах|утечк|признак|след)/u.test(words[i]!) && ABSENT.test(words[i + 2] ?? '')) return true;
  const [next, after] = [words[i + 1] ?? '', words[i + 2] ?? ''];
  return ABSENT.test(next) || (next === 'не' && NOT_FOUND.test(after));
}
