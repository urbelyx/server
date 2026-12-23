import { forbidden, HttpError } from '../../../http/errors.ts';
import { allowsService, delegatedIn, hasPermission, roleScopeOf, serviceFilter, servicesWith, type Principal } from '../../rights/index.ts';
import { isRunning } from './dispatch-rules.ts';
import type { ListScope } from '../repo/list.ts';

interface TaskRef {
  serviceId: string;
  assigneeId: string | null;
  status?: string;
  quiet?: boolean;
  outage?: { link: string } | null;
  dispatch?: { state: string } | null;
}

/** Может ли сотрудник действовать с правом над задачей: own — только своя, service — своей службы, org — любая. */
export function allows(me: Principal, permission: string, task: TaskRef): boolean {
  if (roleScopeOf(me, permission) === 'own' && task.assigneeId === me.userId) return true;
  return allowsService(me, permission, task.serviceId);
}

export function ensure(me: Principal, permission: string, task: TaskRef): void {
  if (!allows(me, permission, task)) throw forbidden();
}

/**
 * Принять работу (или вернуть) вправе начальник этой службы, его заместитель и мастер с поручением.
 * Роль начальника действует только там, где он начальник, а не во всех своих службах.
 */
export function canAccept(me: Principal, task: TaskRef): boolean {
  const chief = me.memberships.some((m) => m.serviceId === task.serviceId && m.position === 'chief');
  return (chief && hasPermission(me.roles, 'tasks.confirm')) || delegatedIn(me, 'tasks.confirm', task.serviceId);
}

/** Просить о передаче и отвечать на неё за службу: её начальник или действующий заместитель (решение владельца 23.12). */
export function canHandOver(me: Principal, serviceId: string): boolean {
  const chief = me.memberships.some((m) => m.serviceId === serviceId && m.position === 'chief');
  return (chief && hasPermission(me.roles, 'tasks.handover')) || delegatedIn(me, 'tasks.handover', serviceId);
}

export const handoverServices = (me: Principal): string[] => servicesWith(me, 'tasks.handover').filter((id) => canHandOver(me, id));

/** Диспетчер: решает споры и передаёт сразу, без подтверждения. */
export const settlesHandovers = (me: Principal): boolean => roleScopeOf(me, 'tasks.handover') === 'org';

/** Служба меняется в обход подтверждения — так может только диспетчер. */
export function ensureDirect(me: Principal, from: string, to: string): void {
  if (from !== to && !settlesHandovers(me)) {
    throw new HttpError(403, 'needs_confirmation', 'В другую службу заявка уходит после её согласия. Попросите о передаче');
  }
}

/**
 * Задача в очереди своей службы, которую можно взять себе: новая, без исполнителя, не «тихая».
 * Пока идёт подбор, заявку берут только по предложению.
 * Нужны право tasks.complete и место в службе задачи — даже если задачи сотрудник видит только свои.
 */
export function canTake(me: Principal, task: TaskRef): boolean {
  return (
    hasPermission(me.roles, 'tasks.complete') &&
    me.memberships.some((m) => m.serviceId === task.serviceId) &&
    task.status === 'new' && task.assigneeId === null && !task.quiet && !isRunning(task.dispatch) && task.outage?.link !== 'check'
  );
}

/** Видна ли задача: по охвату tasks.view или как задача очереди, которую можно взять себе. */
export const canView = (me: Principal, task: TaskRef) => allows(me, 'tasks.view', task) || canTake(me, task);

/** Фильтр списка задач по охвату tasks.view. */
export function listScope(me: Principal): ListScope {
  if (serviceFilter(me, 'tasks.view') === null) return { serviceIds: null, assigneeId: null };
  const scope = roleScopeOf(me, 'tasks.view');
  const serviceIds = servicesWith(me, 'tasks.view');
  if (scope === 'service') return { serviceIds, assigneeId: null };
  return serviceIds.length ? { serviceIds, assigneeId: me.userId, either: true } : { serviceIds: null, assigneeId: me.userId };
}

/** Охват очереди «можно взять себе»: свои службы, если есть право tasks.complete. */
export function queueScope(me: Principal): ListScope | null {
  if (!hasPermission(me.roles, 'tasks.complete')) return null;
  return { serviceIds: me.memberships.map((m) => m.serviceId), assigneeId: null };
}
