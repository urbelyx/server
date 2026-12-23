import { loadContract, type Grant, type Scope, type StandInSpec } from '../../../contract/index.ts';
import { noteDeputy } from './acting.ts';
import { grantsForRoles } from './grants.ts';
import type { Principal } from './guard.ts';

/** Описание вида именного полномочия (rights/stand-ins.yaml договора). */
export const powerSpec = (kind: string): StandInSpec | undefined => loadContract().standIns.find((s) => s.code === kind);

const powerGrants = (kind: string): string[] => powerSpec(kind)?.grants ?? [];

/** Виды полномочий, которые дают право. */
export const powersWith = (permission: string): string[] =>
  loadContract().standIns.filter((s) => s.grants.includes(permission)).map((s) => s.code);

/** Где право дано поимённо, а не ролью: номера служб, null — вся организация. */
const delegatedAt = (me: Principal, permission: string): (string | null)[] =>
  (me.standIns ?? []).filter((s) => powerGrants(s.kind).includes(permission)).map((s) => s.serviceId);

/** Охват права по ролям, без замещений: own, service, org или null. */
export function roleScopeOf(me: Principal, permission: string): Scope | null {
  return grantsForRoles(me.roles).find((g) => g.permission === permission)?.scope ?? null;
}

/** Охват права с учётом полномочий. Охват service: список служб — в servicesWith, это не всегда все свои службы. */
export function scopeOf(me: Principal, permission: string): Scope | null {
  const scope = roleScopeOf(me, permission);
  const delegated = delegatedAt(me, permission);
  if (scope === 'org' || delegated.includes(null)) return 'org';
  return delegated.length ? 'service' : scope;
}

/** Все права сотрудника: роли и именные полномочия (для «кто я» и проверки запроса). */
export function grantsOf(me: Principal): Grant[] {
  const codes = new Set(grantsForRoles(me.roles).map((g) => g.permission));
  for (const s of me.standIns ?? []) for (const code of powerGrants(s.kind)) codes.add(code);
  return [...codes].map((permission) => ({ permission, scope: scopeOf(me, permission)! }));
}

export function serviceIdsOf(me: Principal): string[] {
  return me.memberships.map((m) => m.serviceId);
}

/** Службы, где право действует: по роли — все свои, по полномочию — только та служба. Охват org сюда не входит. */
export function servicesWith(me: Principal, permission: string): string[] {
  const own = roleScopeOf(me, permission) === 'service' ? serviceIdsOf(me) : [];
  return [...new Set([...own, ...delegatedAt(me, permission).filter((id) => id !== null)])];
}

/** Право в этой службе есть у него как у заместителя — отметить для журнала. */
function markDeputy(me: Principal, permission: string, serviceId: string): void {
  const deputy = (me.standIns ?? []).some((s) => s.asDeputy && s.serviceId === serviceId && powerGrants(s.kind).includes(permission));
  if (deputy) noteDeputy(me.userId, permission, serviceId);
}

/** Можно ли действовать с правом в этой службе: охват org — везде, service — только в своих службах. */
export function allowsService(me: Principal, permission: string, serviceId: string): boolean {
  markDeputy(me, permission, serviceId);
  return scopeOf(me, permission) === 'org' || servicesWith(me, permission).includes(serviceId);
}

/** Дано ли право в этой службе поимённо: замещением, поручением или полномочием на всю организацию. */
export const delegatedIn = (me: Principal, permission: string, serviceId: string): boolean => {
  markDeputy(me, permission, serviceId);
  return delegatedAt(me, permission).some((id) => id === null || id === serviceId);
};

/**
 * Фильтр списка по охвату: null — видно всё в организации, иначе список служб.
 * Охват own модули обрабатывают сами (например, «мои задачи»).
 */
export function serviceFilter(me: Principal, permission: string): string[] | null {
  return scopeOf(me, permission) === 'org' ? null : servicesWith(me, permission);
}
