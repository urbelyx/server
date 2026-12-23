import { forbidden } from '../../../http/errors.ts';
import { allowsService, hasPermission, scopeOf, type Principal } from '../../rights/index.ts';
import { isRunning } from './dispatch-rules.ts';
import type { ListScope } from '../repo/list.ts';

interface TaskRef {
  serviceId: string;
  assigneeId: string | null;
  status?: string;
  quiet?: boolean;
  dispatch?: { state: string } | null;
}

/** Может ли сотрудник действовать с правом над задачей: own — только своя, service — своей службы, org — любая. */
export function allows(me: Principal, permission: string, task: TaskRef): boolean {
  if (scopeOf(me, permission) === 'own') return task.assigneeId === me.userId;
  return allowsService(me, permission, task.serviceId);
}

export function ensure(me: Principal, permission: string, task: TaskRef): void {
  if (!allows(me, permission, task)) throw forbidden();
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
    task.status === 'new' && task.assigneeId === null && !task.quiet && !isRunning(task.dispatch)
  );
}

/** Видна ли задача: по охвату tasks.view или как задача очереди, которую можно взять себе. */
export const canView = (me: Principal, task: TaskRef) => allows(me, 'tasks.view', task) || canTake(me, task);

/** Фильтр списка задач по охвату tasks.view. */
export function listScope(me: Principal): ListScope {
  const scope = scopeOf(me, 'tasks.view');
  if (scope === 'org') return { serviceIds: null, assigneeId: null };
  if (scope === 'service') return { serviceIds: me.memberships.map((m) => m.serviceId), assigneeId: null };
  return { serviceIds: null, assigneeId: me.userId };
}

/** Охват очереди «можно взять себе»: свои службы, если есть право tasks.complete. */
export function queueScope(me: Principal): ListScope | null {
  if (!hasPermission(me.roles, 'tasks.complete')) return null;
  return { serviceIds: me.memberships.map((m) => m.serviceId), assigneeId: null };
}
