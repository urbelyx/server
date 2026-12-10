import type { PoolClient } from 'pg';
import { badRequest, forbidden, fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getDefaultService, getService, onDutyNow, type Service } from '../../services/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { listTasks, type TaskListQuery } from '../repo/list.ts';
import * as repo from '../repo/tasks.ts';
import { allows, listScope } from './access.ts';
import { decideDelivery, dueAt } from './rules.ts';

export interface TaskInput {
  workTypeId: string;
  title: string;
  address: repo.TaskAddress;
  applicantPhone?: string;
  serviceId?: string;
}

/** Служба задачи: указанная, иначе служба вида работ, иначе служба по умолчанию. */
async function resolveService(db: PoolClient, wt: WorkType, serviceId?: string): Promise<Service> {
  const id = serviceId ?? wt.serviceId;
  const service = id ? await getService(db, id) : await getDefaultService(db);
  if (!service) throw badRequest(id ? 'Служба не найдена' : 'Не указана служба и нет службы по умолчанию');
  return service;
}

export async function create(db: PoolClient, me: Principal, input: TaskInput): Promise<repo.Task> {
  const wt = await getWorkType(db, input.workTypeId);
  if (!wt) throw badRequest('Вид работ не найден');
  const service = await resolveService(db, wt, input.serviceId);
  if (!allows(me, 'tasks.create', { serviceId: service.id, assigneeId: null })) throw forbidden();
  const delivery = decideDelivery(service.deliveryMode, await onDutyNow(db, service.id));
  const now = new Date();
  const id = await repo
    .insertTask(db, me.orgId, {
      workTypeId: wt.id, title: input.title, address: input.address, applicantPhone: input.applicantPhone ?? null,
      serviceId: service.id, source: { kind: 'manual', externalId: null }, ...delivery,
      dueAt: dueAt(now, wt.dueMinutes), createdAt: now.toISOString(),
    })
    .catch((e) => Promise.reject(fromDbError(e) ?? e));
  const details = { serviceId: service.id, delivery: service.deliveryMode, assigneeId: delivery.assigneeId };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.created', objectType: 'task', objectId: id, details });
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
