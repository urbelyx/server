export { outagesRoutes } from './routes/outages.ts';
export { matchOutage, type OutageMatch } from './service/match.ts';
export { rematchOutage, verify, type Claim } from './service/verify.ts';
export { runOutageChecks } from './service/overdue.ts';
export { callComplaint, isPlannedNotice, ownFault, saysWholeHouse } from './service/words.ts';
export type { Resource } from './repo/outages.ts';
