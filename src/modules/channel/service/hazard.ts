// Правила опасности вынесены в отдельный модуль: по ним же идёт аварийный сигнал по задаче из любого источника.
import { saidDangers, type HazardKind } from '../../hazard/index.ts';
import type { Draft } from './types.ts';

export { continuesDanger, detectHazard, HAZARD_REPLIES, type HazardKind } from '../../hazard/index.ts';

/** О какой опасности житель говорит сейчас, от самой страшной; null — ни о какой. «Запах газа устранили» — уже ни о какой. */
export const dangerNow = (text: string): HazardKind | null => saidDangers(text)[0] ?? null;

type Said = Pick<Draft, 'problem' | 'hazard' | 'number'>;

/** Заявка у диспетчера, и тревога по ней поднята. */
export const alarmed = (d: Pick<Draft, 'hazard' | 'number'>): boolean => d.number !== undefined && d.hazard === 'yes';

export const namesDanger = (text: string): boolean => dangerNow(text) !== null;

/**
 * Опасность в новых словах жителя или в них вместе с уже сказанным: «вода течёт» … «на щиток». Тревога по черновику уже поднята —
 * прежние слова известны, важны только новые.
 */
export const dangerIn = (draft: Said | null, text: string): HazardKind | null =>
  dangerNow(text) ?? (draft?.problem && !alarmed(draft) ? dangerNow(`${draft.problem}\n${text}`) : null);

export const dangerWith = (draft: Said | null, text: string): boolean => dangerIn(draft, text) !== null;
