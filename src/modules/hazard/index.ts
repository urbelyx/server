export { detectHazard, detectHazards, HAZARD_REPLIES, type HazardKind } from './service/hazard.ts';
export { continuesDanger, HAZARD_ORDER, newDangers, saidDangers, withoutOver } from './service/mentions.ts';
export { normalize } from './service/normalize.ts';
export * as EMERGENCY from './emergency-sql.ts';
