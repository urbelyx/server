export { deputyServices, runAs } from './service/acting.ts';
export { rightsRoutes } from './routes/rights.ts';
export { authorize, type Principal, type Position, type StandInKind, type HeldPower, type Decision } from './service/guard.ts';
export { grantsForRoles, hasPermission, isPrivileged, roleCodes } from './service/grants.ts';
export { scopeOf, roleScopeOf, serviceIdsOf, servicesWith, allowsService, delegatedIn, grantsOf, serviceFilter, powerSpec, powersWith } from './service/scope.ts';
