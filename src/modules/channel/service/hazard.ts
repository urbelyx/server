// Правила опасности вынесены в отдельный модуль: по ним же идёт аварийный сигнал по задаче из любого источника.
export { continuesDanger, detectHazard, HAZARD_REPLIES, type HazardKind } from '../../hazard/index.ts';
