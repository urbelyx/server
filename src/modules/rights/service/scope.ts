import type { Scope } from '../../../contract/index.ts';
import { grantsForRoles } from './grants.ts';
import type { Principal } from './guard.ts';

/** Охват права у сотрудника: own, service, org или null, если права нет. */
export function scopeOf(me: Principal, permission: string): Scope | null {
  return grantsForRoles(me.roles).find((g) => g.permission === permission)?.scope ?? null;
}

export function serviceIdsOf(me: Principal): string[] {
  return me.memberships.map((m) => m.serviceId);
}

/** Можно ли действовать с правом в этой службе: охват org — везде, service — только в своих службах. */
export function allowsService(me: Principal, permission: string, serviceId: string): boolean {
  const scope = scopeOf(me, permission);
  if (scope === 'org') return true;
  return scope === 'service' && serviceIdsOf(me).includes(serviceId);
}

/**
 * Фильтр списка по охвату: null — видно всё в организации, иначе список служб.
 * Охват own модули обрабатывают сами (например, «мои задачи»).
 */
export function serviceFilter(me: Principal, permission: string): string[] | null {
  return scopeOf(me, permission) === 'org' ? null : serviceIdsOf(me);
}
