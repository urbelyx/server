import type { PoolClient } from 'pg';
import { badRequest, forbidden } from '../../../http/errors.ts';
import { hasPermission, type Principal } from '../../rights/index.ts';
import { houseExists } from '../../houses/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import { countTasks } from '../repo/counts.ts';
import { listTasks, type TaskFilters } from '../repo/list.ts';
import * as repo from '../repo/tasks.ts';
import { allows, canView, listScope } from './access.ts';
import { notVisible } from './moved.ts';
import { insertPlanned, placeFor, refuseArea } from './insert.ts';
import { dueAt } from './rules.ts';

export interface TaskInput {
  workTypeId: string;
  title: string;
  description?: string;
  address: repo.TaskAddress;
  applicantPhone?: string;
  serviceId?: string;
}

export async function create(db: PoolClient, me: Principal, input: TaskInput): Promise<repo.Task> {
  const wt = await getWorkType(db, input.workTypeId);
  if (!wt) throw badRequest('Вид работ не найден');
  if (input.address.houseId && !(await houseExists(db, input.address.houseId))) throw badRequest('Дом не найден');
  const { service, attention } = await placeFor(db, wt, input.serviceId, input.address.houseId);
  if (!allows(me, 'tasks.create', { serviceId: service.id, assigneeId: null })) throw forbidden();
  if (input.serviceId) await refuseArea(db, service, input.address.houseId, wt.id);
  const id = await insertPlanned(db, me.orgId, me.userId, {
    workTypeId: wt.id, service, title: input.title, description: input.description ?? null, address: input.address,
    applicantPhone: input.applicantPhone ?? null, source: { kind: 'manual', externalId: null },
    dueAt: dueAt(new Date(), wt.dueMinutes), receivedAt: new Date().toISOString(), externalDueAt: null, attention,
  });
  return (await repo.getTask(db, id))!;
}

export async function get(db: PoolClient, me: Principal, id: string): Promise<repo.Task> {
  const task = await repo.getTask(db, id);
  if (!task || !canView(me, task)) throw await notVisible(db, me, task);
  return task;
}

export interface ListInput extends TaskFilters {
  available?: boolean;
  sort?: 'created' | 'due';
  limit: number;
  cursor?: string;
}

/** Список по правам. «Можно взять себе» — новые без исполнителя в своих службах, но только из видимых целиком. */
export async function list(db: PoolClient, me: Principal, q: ListInput) {
  const { available, ...rest } = q;
  if (!available) return listTasks(db, { ...rest, scope: listScope(me) });
  if (!hasPermission(me.roles, 'tasks.complete')) throw forbidden();
  const among = me.memberships.map((m) => m.serviceId);
  return listTasks(db, { ...rest, status: ['new'], unassigned: true, quiet: false, offering: false, noOutageCheck: true, among, scope: listScope(me) });
}

export async function counts(db: PoolClient, me: Principal, serviceId?: string) {
  return countTasks(db, listScope(me), me.userId, serviceId);
}
