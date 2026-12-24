// Правила опасности вынесены в отдельный модуль: по ним же идёт аварийный сигнал по задаче из любого источника.
import { saidDangers } from '../../hazard/index.ts';

export { continuesDanger, detectHazard, HAZARD_REPLIES, type HazardKind } from '../../hazard/index.ts';

/** Житель говорит, что опасно сейчас. «Запах газа устранили» — уже нет. */
export const namesDanger = (text: string): boolean => saidDangers(text).length > 0;
