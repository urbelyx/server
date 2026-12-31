// Житель сказал сразу о двух бедах: диспетчер отделяет вторую в свою заявку (решение владельца 25.12.2026).
// Обращение остаётся одним: второй раз оно не считается, и об известной опасности второй раз не зовут. Жителю ничего не отправляется.
import type { PoolClient } from 'pg';
import { badRequest, conflict, forbidden } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { bumpVersion } from '../repo/waits.ts';
import { allows, isDispatcher } from './access.ts';
import { lockVisible } from './actions.ts';
import { lockHousesForRecheck } from './emergency.ts';
import { insertPlanned, placeFor, refuseArea } from './insert.ts';
import { noPlace } from './no-place.ts';
import { waitsCheck } from './outage-move.ts';
import { dueAt } from './rules.ts';

export interface SplitInput {
  workTypeId: string;
  description: string;
  serviceId?: string;
  expectedVersion?: number;
}

function ensureSplits(task: repo.Task): void {
  if (task.status === 'closed' || task.status === 'cancelled') throw conflict('Заявка уже закончена. Заведите новую', 'bad_status');
  if (task.quiet) throw conflict('Задача из прошлого — только учёт: разделить её нельзя', 'quiet_task');
  if (task.fieldWork) throw conflict('Эту работу выдала организация, обращения за ней нет', 'org_work');
  if (waitsCheck(task)) throw conflict('Сначала решите, связана ли заявка с отключением', 'outage_check');
  if (noPlace(task.address)) throw conflict('Сначала укажите адрес', 'no_address');
}

export async function split(db: PoolClient, me: Principal, id: string, i: SplitInput): Promise<repo.Task> {
  // Дом занимается раньше заявки — в том же порядке, что у нового обращения.
  await lockHousesForRecheck(db, [(await repo.getTask(db, id))?.address.houseId ?? null]);
  const task = await lockVisible(db, me, id, i.expectedVersion);
  if (!isDispatcher(me)) throw forbidden();
  ensureSplits(task);
  const description = i.description.trim();
  if (!description) throw badRequest('Напишите, что ещё случилось');
  const wt = await getWorkType(db, i.workTypeId);
  if (!wt) throw badRequest('Вид работ не найден');
  const { service, attention } = await placeFor(db, wt, i.serviceId, task.address.houseId);
  if (!allows(me, 'tasks.create', { serviceId: service.id, assigneeId: null })) throw forbidden();
  if (i.serviceId) await refuseArea(db, service, task.address.houseId, wt.id);
  const receivedAt = new Date(task.receivedAt);
  const partId = await insertPlanned(db, me.orgId, me.userId, {
    workTypeId: wt.id, service, title: wt.title, description, address: task.address, applicantPhone: task.applicantPhone,
    source: { kind: 'manual', externalId: null }, dueAt: dueAt(receivedAt, wt.dueMinutes), receivedAt: receivedAt.toISOString(),
    externalDueAt: null, attention, partOf: { taskId: id, subject: task.emergencyGroup ?? id, by: me.userId },
  });
  // Двое делят одну заявку: второй со старой карточкой увидит, что её уже разделили.
  await bumpVersion(db, id);
  const details = { partId, serviceId: service.id, workTypeId: wt.id };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.split', objectType: 'task', objectId: id, details });
  return (await repo.getTask(db, partId))!;
}
