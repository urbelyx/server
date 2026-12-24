export { detectHazard, detectHazards, HAZARD_REPLIES, type HazardKind } from './service/hazard.ts';
export {
  ABOUT_PEOPLE, continuesDanger, HAZARD_ORDER, newDangers, newMentions, saidDangers, saidMentions, withoutOver, worsens, type Mention,
} from './service/mentions.ts';
export { apart, merged, placesIn, placeText, relationOf, samePlace, whereIs, type DangerPlace, type Spot } from './service/place.ts';
export { normalize } from './service/normalize.ts';
export * as EMERGENCY from './emergency-sql.ts';
