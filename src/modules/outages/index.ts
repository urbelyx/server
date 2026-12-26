export { outagesRoutes } from './routes/outages.ts';
export { matchOutage, type OutageMatch } from './service/match.ts';
export { afterLink, covers, rematchOutage, verify, type AfterLink, type Claim } from './service/verify.ts';
export { runOutageChecks } from './service/overdue.ts';
export { lateLine, PROGRAM_LINES } from './service/known.ts';
export { additionOf, callComplaint, isPlannedNotice, ownFault, saysWholeHouse, sumOf, type Addition } from './service/words.ts';
export type { Resource } from './repo/outages.ts';
export { outagesAtHouse, type OutageAtHouse } from './service/at-house.ts';
