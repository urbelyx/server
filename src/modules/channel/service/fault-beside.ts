// Неисправность рядом со справочным вопросом: «батареи холодные, сделайте перерасчёт» — это и вопрос, и заявка.
// Сообщение делится на части; часть, которую узнала справка («в квитанции нет горячей воды»), неисправностью не считается.
import { matchCodes } from '../../reference/index.ts';
import { INTENT_CONFIDENCE } from './engine-hint.ts';
import { faultKinds, isAllClear, type ProblemKind } from './problem.ts';
import { normalize } from './text.ts';
import type { Hint } from './types.ts';

/** О чём сама тема: такая «неисправность» — предмет вопроса, и справка на него отвечает. */
const OWN_KINDS: Record<string, readonly ProblemKind[]> = {
  intercom: ['intercom_door'],
  garbage: ['garbage_chute'],
  water_outage: ['no_water', 'no_hot_water'],
  heating_season: ['no_heating', 'weak_heating'],
};
/** Темы про деньги и бумаги: если помощник (ИИ) при этом видит жалобу, речь о чём-то ещё, а не о самой теме. */
const PAPER_TOPICS = new Set(['recalculation', 'billing', 'meter_readings', 'documents']);
/** Опасное принимаем и в прошедшем времени: «вчера был запах газа». */
const ALWAYS = new Set<Fault>(['gas', 'explosion']);

const SENTENCE_PARTS = /[,.;:!?()\n—–]+|\s-\s/u;
/** Где в сплошном тексте без знаков начинается другая мысль: «батареи холодные сделайте перерасчёт». */
const NEW_THOUGHT = new RegExp(
  '\\s+(?:и|а|но|еще|также|плюс|поэтому|потому что|так как|за то что|из-за того что)\\s+(?!нет(?!\\s+\\p{L}))'
  + '|\\s+(?=(?:сделайте|сделать|прошу|просим|требую|требуем|хочу|хотим|нужн[аоы]?|нужен|надо|дайте|верните|положен|подскажите|скажите|можно|как|когда|куда|где|кто|сколько|почему|какой|какая|какие)(?![\\p{L}]))',
  'u',
);
const PAST = /(?<![\p{L}])(?:был[аио]?|прошл\p{L}*|отключали|пропадал[аио]?|отсутствовал[аио]?|грели|топили)(?![\p{L}])/u;
const STILL = /(?<![\p{L}])(?:и\s+(?:сейчас\s+)?нет|до\s+сих\s+пор|все\s+еще|по-прежнему|опять|снова)(?![\p{L}])/u;
const HYPOTHETICAL = /^(?:а\s+)?(?:если|когда)(?![\p{L}])/u;

/** Поломка, для которой вида нет («слабый напор», «отвалилась плитка в подъезде»): что случилось и с чем — рядом. */
const BROKEN = '(?:слома\\p{L}*|не\\s+работа\\p{L}*|отвалил\\p{L}*|обвалил\\p{L}*|упал[аио]?|разбит\\p{L}*|треснул\\p{L}*|не\\s+закрыва\\p{L}*|не\\s+открыва\\p{L}*|засор\\p{L}*|слаб\\p{L}*|холодн\\p{L}*)';
const HOUSE_PART = '(?:напор|давлени|плитк|штукатурк|окн[оа]|двер|перил|лестниц|подъезд|крыш|подвал|батаре|кран|труб|унитаз|полотенцесушител|лифт|стояк)';
const UNNAMED = new RegExp(`${BROKEN}.{0,40}(?<![\\p{L}])${HOUSE_PART}|(?<![\\p{L}])${HOUSE_PART}.{0,40}${BROKEN}`, 'u');

const aboutTopic = (n: string) => matchCodes(n).length > 0;

type Fault = ProblemKind | 'unnamed';

function inPart(n: string): Fault[] {
  if (HYPOTHETICAL.test(n)) return [];
  const kinds: Fault[] = faultKinds(n);
  if (kinds.length === 0 && UNNAMED.test(n) && !isAllClear(n)) kinds.push('unnamed');
  return PAST.test(n) && !STILL.test(n) ? kinds.filter((k) => ALWAYS.has(k)) : kinds;
}

/** Виды неисправностей, о которых житель говорит сам по себе, а не внутри справочного вопроса. */
function faultsAside(raw: string): Set<Fault> {
  const parts = raw.split(SENTENCE_PARTS).map(normalize).filter(Boolean)
    .flatMap((p) => (aboutTopic(p) ? p.split(NEW_THOUGHT).filter(Boolean) : [p]));
  const found = new Set<Fault>();
  // Соседние части без темы смотрим и вместе: «батареи в зале, спальне и кухне, холодные».
  let run: string[] = [];
  for (const p of [...parts, null]) {
    if (p !== null && !aboutTopic(p)) {
      run.push(p);
      continue;
    }
    for (const piece of [...run, run.join(' ')]) for (const k of inPart(piece)) found.add(k);
    run = [];
  }
  return found;
}

/** Есть ли в сообщении неисправность помимо темы справки, на которую бот отвечает (topic — код темы или null). */
export function faultBeside(raw: string, topic: string | null, hint: Hint | null = null): boolean {
  const own = (topic && OWN_KINDS[topic]) || [];
  const paper = topic !== null && PAPER_TOPICS.has(topic);
  if ([...faultsAside(raw)].some((k) => (k === 'unnamed' ? paper || topic === null : !own.includes(k)))) return true;
  return Boolean(paper && hint?.intent === 'problem' && hint.confidence >= INTENT_CONFIDENCE);
}
