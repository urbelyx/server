export { rightsRoutes } from './routes/rights.ts';
export { authorize, type Principal, type Position, type StandInKind, type Decision } from './service/guard.ts';
export { grantsForRoles, hasPermission, isPrivileged } from './service/grants.ts';
export { scopeOf, roleScopeOf, serviceIdsOf, servicesWith, allowsService, delegatedIn, grantsOf, serviceFilter } from './service/scope.ts';
