export { detectHazard, detectHazards, HAZARD_REPLIES, type HazardKind } from './service/hazard.ts';
export {
  ABOUT_PEOPLE, continuesDanger, HAZARD_ORDER, joinedMentions, newDangers, newMentions, saidDangers, saidMentions, worsens, type Mention,
} from './service/mentions.ts';
export { saysNews, worseForHouse, worseWithoutName } from './service/news.ts';
export { apart, flatText, merged, placesIn, placeText, relationOf, samePlace, whereIs, type DangerPlace, type Spot } from './service/place.ts';
export { hintsTrouble } from './service/signs.ts';
export { withoutOldRuptures } from './service/words-near.ts';
export { normalize } from './service/normalize.ts';
export * as EMERGENCY from './emergency-sql.ts';
