import type { PoolClient } from 'pg';
import { badRequest, forbidden, notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { houseExists } from '../../houses/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import { listTasks, type TaskListQuery } from '../repo/list.ts';
import * as repo from '../repo/tasks.ts';
import { allows, listScope } from './access.ts';
import { insertPlanned, resolveService } from './insert.ts';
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
  const service = await resolveService(db, wt, input.serviceId);
  if (!allows(me, 'tasks.create', { serviceId: service.id, assigneeId: null })) throw forbidden();
  const id = await insertPlanned(db, me.orgId, me.userId, {
    workTypeId: wt.id, service, title: input.title, description: input.description ?? null, address: input.address,
    applicantPhone: input.applicantPhone ?? null, source: { kind: 'manual', externalId: null },
    dueAt: dueAt(new Date(), wt.dueMinutes), receivedAt: new Date().toISOString(), externalDueAt: null,
  });
  return (await repo.getTask(db, id))!;
}

export async function get(db: PoolClient, me: Principal, id: string): Promise<repo.Task> {
  const task = await repo.getTask(db, id);
  if (!task || !allows(me, 'tasks.view', task)) throw notFound();
  return task;
}

export async function list(db: PoolClient, me: Principal, q: Omit<TaskListQuery, 'serviceIds' | 'assigneeId'>) {
  return listTasks(db, { ...q, ...listScope(me) });
}
