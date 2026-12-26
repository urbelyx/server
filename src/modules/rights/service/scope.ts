import { loadContract, type Grant, type Scope, type StandInSpec } from '../../../contract/index.ts';
import { noteDeputy } from './acting.ts';
import { grantsForRoles } from './grants.ts';
import type { Principal } from './guard.ts';
import { scopeAt } from './positions.ts';

/** Описание вида именного полномочия (rights/stand-ins.yaml договора). */
export const powerSpec = (kind: string): StandInSpec | undefined => loadContract().standIns.find((s) => s.code === kind);

const powerGrants = (kind: string): string[] => powerSpec(kind)?.grants ?? [];

/** Виды полномочий, которые дают право. */
export const powersWith = (permission: string): string[] =>
  loadContract().standIns.filter((s) => s.grants.includes(permission)).map((s) => s.code);

/** Где право дано поимённо, а не ролью: номера служб, null — вся организация. */
const delegatedAt = (me: Principal, permission: string): (string | null)[] =>
  (me.standIns ?? []).filter((s) => powerGrants(s.kind).includes(permission)).map((s) => s.serviceId);

const WIDTH: Record<Scope, number> = { own: 1, service: 2, org: 3 };
const widest = (list: (Scope | null)[]): Scope | null =>
  list.reduce((best, s) => (s && (!best || WIDTH[s] > WIDTH[best]) ? s : best), null);

/** Охват, который дают роли сами по себе, без учёта должностей. */
const byRoles = (me: Principal, permission: string): Scope | null =>
  grantsForRoles(me.roles).find((g) => g.permission === permission)?.scope ?? null;

/** Охват права по ролям в этой службе: по должности в ней (positions.ts). Не состоит в службе — только «вся организация» и «своё». */
function roleScopeIn(me: Principal, permission: string, serviceId: string): Scope | null {
  const at = me.memberships.find((m) => m.serviceId === serviceId);
  if (at) return scopeAt(me.roles, at.position, permission);
  const scope = byRoles(me, permission);
  return scope === 'service' ? null : scope;
}

/**
 * Самый широкий охват права по ролям, без замещений: own, service, org или null. Где именно действует service — в servicesWith.
 * Роль, которой ни в одной службе не подходит должность, прав службы не даёт.
 */
export function roleScopeOf(me: Principal, permission: string): Scope | null {
  if (!me.memberships.length) return byRoles(me, permission);
  return widest(me.memberships.map((m) => scopeAt(me.roles, m.position, permission)));
}

/** По роли здесь только «своё»: право действует, когда заявка назначена самому сотруднику. */
export const ownIn = (me: Principal, permission: string, serviceId: string): boolean => roleScopeIn(me, permission, serviceId) === 'own';

/** Службы, где по роли только «своё»; null — везде: роли не дают права шире ни при какой должности. */
export const ownServices = (me: Principal, permission: string): string[] | null =>
  (byRoles(me, permission) === 'own' ? null : serviceIdsOf(me).filter((id) => ownIn(me, permission, id)));

/** Охват права с учётом полномочий. Охват service: список служб — в servicesWith, это не всегда все свои службы. */
export function scopeOf(me: Principal, permission: string): Scope | null {
  const scope = roleScopeOf(me, permission);
  const delegated = delegatedAt(me, permission);
  if (scope === 'org' || delegated.includes(null)) return 'org';
  return delegated.length ? 'service' : scope;
}

/** Все права сотрудника: роли и именные полномочия (для «кто я»). У охвата service — службы, где право действует: те же, что проверяет ядро. */
export function grantsOf(me: Principal): (Grant & { serviceIds?: string[] })[] {
  const codes = new Set(grantsForRoles(me.roles).map((g) => g.permission));
  for (const s of me.standIns ?? []) for (const code of powerGrants(s.kind)) codes.add(code);
  return [...codes].flatMap((permission) => {
    const scope = scopeOf(me, permission);
    if (!scope) return [];
    return [scope === 'service' ? { permission, scope, serviceIds: servicesWith(me, permission) } : { permission, scope }];
  });
}

export function serviceIdsOf(me: Principal): string[] {
  return me.memberships.map((m) => m.serviceId);
}

/** Службы, где право действует: по роли — где должность ей подходит, по полномочию — только та служба. Охват org сюда не входит. */
export function servicesWith(me: Principal, permission: string): string[] {
  const own = serviceIdsOf(me).filter((id) => roleScopeIn(me, permission, id) === 'service');
  return [...new Set([...own, ...delegatedAt(me, permission).filter((id) => id !== null)])];
}

/** Право в этой службе есть у него как у заместителя — отметить для журнала. */
function markDeputy(me: Principal, permission: string, serviceId: string): void {
  const deputy = (me.standIns ?? []).some((s) => s.asDeputy && s.serviceId === serviceId && powerGrants(s.kind).includes(permission));
  if (deputy) noteDeputy(me.userId, permission, serviceId);
}

/** Можно ли действовать с правом в этой службе: охват org — везде, service — только в службах из servicesWith. */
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
