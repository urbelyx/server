import { forbidden } from '../../../http/errors.ts';
import { allowsService, scopeOf, type Principal } from '../../rights/index.ts';

interface TaskRef {
  serviceId: string;
  assigneeId: string | null;
}

/** Может ли сотрудник действовать с правом над задачей: own — только своя, service — своей службы, org — любая. */
export function allows(me: Principal, permission: string, task: TaskRef): boolean {
  if (scopeOf(me, permission) === 'own') return task.assigneeId === me.userId;
  return allowsService(me, permission, task.serviceId);
}

export function ensure(me: Principal, permission: string, task: TaskRef): void {
  if (!allows(me, permission, task)) throw forbidden();
}

export interface ListScope {
  serviceIds: string[] | null;
  assigneeId: string | null;
}

/** Фильтр списка задач по охвату tasks.view. */
export function listScope(me: Principal): ListScope {
  const scope = scopeOf(me, 'tasks.view');
  if (scope === 'org') return { serviceIds: null, assigneeId: null };
  if (scope === 'service') return { serviceIds: me.memberships.map((m) => m.serviceId), assigneeId: null };
  return { serviceIds: null, assigneeId: me.userId };
}
