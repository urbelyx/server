import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { getService } from '../../services/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { lockVisible } from './actions.ts';
import { ensure } from './access.ts';
import { deliveryOf } from './deliver.ts';
import { refuseArea } from './insert.ts';
import { restartDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { newDanger, raiseDanger } from './danger.ts';
import { checkTriage } from './triage.ts';
import { dueAt, statusRu } from './rules.ts';

export interface TransferInput {
  serviceId: string;
  workTypeId?: string;
  reason: string;
  expectedVersion?: number;
}

const OPEN = ['new', 'assigned', 'in_progress'];

/**
 * Передать открытую задачу в другую службу (другой ЖЭУ, Аварийная, Электрослужба).
 * Исполнитель снимается, доставка — по порядку новой службы. Срок прежний, если вид работ не меняется.
 */
export async function transfer(db: PoolClient, me: Principal, id: string, input: TransferInput): Promise<repo.Task> {
  const task = await lockVisible(db, me, id, input.expectedVersion);
  ensure(me, 'tasks.assign', task);
  checkTriage(me, task);
  if (task.quiet) throw conflict('Задача из прошлого — только учёт: её можно отменить, но не передать', 'quiet_task');
  if (!OPEN.includes(task.status)) throw conflict(`Задача ${statusRu(task.status)} — передать нельзя`, 'bad_status');
  const service = await getService(db, input.serviceId);
  if (!service) throw badRequest('Служба не найдена');
  ensure(me, 'tasks.assign', { serviceId: service.id, assigneeId: null });
  const wt = input.workTypeId ? await getWorkType(db, input.workTypeId) : null;
  if (input.workTypeId && !wt) throw badRequest('Вид работ не найден');
  if (service.id === task.serviceId && !wt) throw conflict('Задача уже в этой службе', 'same_service');
  await refuseArea(db, service, task.address.houseId, wt?.id ?? task.workTypeId);
  const d = await deliveryOf(db, service);
  const danger = wt ? await newDanger(db, task, { title: wt.title }) : null;
  await repo.setTransfer(db, id, {
    serviceId: service.id, workTypeId: wt?.id ?? task.workTypeId, title: wt ? wt.title : task.title,
    dueAt: wt ? dueAt(new Date(task.receivedAt), wt.dueMinutes) : task.dueAt, ...d, reason: input.reason,
  });
  if (danger) await raiseDanger(db, task, danger);
  const details = {
    ...(danger ? { hazard: danger } : {}), from: task.status, to: d.status, fromServiceId: task.serviceId, serviceId: service.id, assigneeId: d.assigneeId,
    workTypeId: wt?.id ?? null, ...(d.dispatch ? { dispatch: true } : {}),
  };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.transfer', objectType: 'task', objectId: id, details });
  await restartDispatch(db, me.orgId, me.userId, id, d.dispatch && !danger && !isUrgent(task));
  return (await repo.getTask(db, id))!;
}
