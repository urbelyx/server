export { rightsRoutes } from './routes/rights.ts';
export { authorize, type Principal, type Position, type Decision } from './service/guard.ts';
export { grantsForRoles, hasPermission } from './service/grants.ts';
export { scopeOf, serviceIdsOf, allowsService, serviceFilter } from './service/scope.ts';
