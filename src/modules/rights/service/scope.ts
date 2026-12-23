import { loadContract, type Grant, type Scope } from '../../../contract/index.ts';
import { grantsForRoles } from './grants.ts';
import type { Principal } from './guard.ts';

/** Права, которые даёт замещение или поручение (rights/stand-ins.yaml договора). */
const standInGrants = (kind: string): string[] => loadContract().standIns.find((s) => s.code === kind)?.grants ?? [];

/** Службы, где право дано замещением, а не ролью. */
const delegatedServices = (me: Principal, permission: string): string[] =>
  (me.standIns ?? []).filter((s) => standInGrants(s.kind).includes(permission)).map((s) => s.serviceId);

/** Охват права по ролям, без замещений: own, service, org или null. */
export function roleScopeOf(me: Principal, permission: string): Scope | null {
  return grantsForRoles(me.roles).find((g) => g.permission === permission)?.scope ?? null;
}

/** Охват права с учётом замещений. Охват service: список служб — в servicesWith, это не всегда все свои службы. */
export function scopeOf(me: Principal, permission: string): Scope | null {
  const scope = roleScopeOf(me, permission);
  if (scope === 'org' || scope === 'service') return scope;
  return delegatedServices(me, permission).length ? 'service' : scope;
}

/** Все права сотрудника: роли и действующие замещения (для «кто я» и проверки запроса). */
export function grantsOf(me: Principal): Grant[] {
  const codes = new Set(grantsForRoles(me.roles).map((g) => g.permission));
  for (const s of me.standIns ?? []) for (const code of standInGrants(s.kind)) codes.add(code);
  return [...codes].map((permission) => ({ permission, scope: scopeOf(me, permission)! }));
}

export function serviceIdsOf(me: Principal): string[] {
  return me.memberships.map((m) => m.serviceId);
}

/** Службы, где право действует: по роли — все свои, по замещению — только та служба. */
export function servicesWith(me: Principal, permission: string): string[] {
  const own = roleScopeOf(me, permission) === 'service' ? serviceIdsOf(me) : [];
  return [...new Set([...own, ...delegatedServices(me, permission)])];
}

/** Можно ли действовать с правом в этой службе: охват org — везде, service — только в своих службах. */
export function allowsService(me: Principal, permission: string, serviceId: string): boolean {
  return roleScopeOf(me, permission) === 'org' || servicesWith(me, permission).includes(serviceId);
}

/** Дано ли право в этой службе замещением или поручением. */
export const delegatedIn = (me: Principal, permission: string, serviceId: string): boolean =>
  delegatedServices(me, permission).includes(serviceId);

/**
 * Фильтр списка по охвату: null — видно всё в организации, иначе список служб.
 * Охват own модули обрабатывают сами (например, «мои задачи»).
 */
export function serviceFilter(me: Principal, permission: string): string[] | null {
  return roleScopeOf(me, permission) === 'org' ? null : servicesWith(me, permission);
}
