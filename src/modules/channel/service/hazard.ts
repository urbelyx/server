// Правила опасности вынесены в отдельный модуль: по ним же идёт аварийный сигнал по задаче из любого источника.
import { saidDangers, withoutOver, type HazardKind } from '../../hazard/index.ts';
import { PROBLEM_KINDS } from './problem-words.ts';

export { continuesDanger, detectHazard, HAZARD_REPLIES, type HazardKind } from '../../hazard/index.ts';

/** Темы бота, которые сами значат опасность: слова в них стоят свободнее («запах какой-то странный, газ»). Отрицание понимают так же. */
const DANGER_TOPICS = ['gas', 'explosion'] as const;

export function dangerTopics(text: string): (typeof DANGER_TOPICS)[number][] {
  const now = withoutOver(text);
  return DANGER_TOPICS.filter((k) => PROBLEM_KINDS[k].re.test(now));
}

/** О какой опасности житель говорит сейчас, от самой страшной; null — ни о какой. «Запах газа устранили» — уже ни о какой. */
export const dangerNow = (text: string): HazardKind | null => saidDangers(text)[0] ?? dangerTopics(text)[0] ?? null;

export const namesDanger = (text: string): boolean => dangerNow(text) !== null;

/**
 * Опасность в новых словах жителя или в них вместе с уже сказанным: «вода течёт» … «на щиток». О черновике, заявка по которому
 * уже у диспетчера, прежние слова известны — важны только новые.
 */
export const dangerIn = (draft: { problem: string | null; number?: number } | null, text: string): HazardKind | null =>
  dangerNow(text) ?? (draft?.problem && draft.number === undefined ? dangerNow(`${draft.problem}\n${text}`) : null);

export const dangerWith = (draft: { problem: string | null; number?: number } | null, text: string): boolean => dangerIn(draft, text) !== null;
