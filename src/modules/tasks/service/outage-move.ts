// У обращения, которое ждёт проверки связи с отключением, исправили адрес, описание или вид работ: прежняя связь могла стать неверной.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { rematchOutage } from '../../outages/index.ts';
import { getService, type Service } from '../../services/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import { setMoved } from '../repo/outage-link.ts';
import type * as repo from '../repo/tasks.ts';
import { deliveryOf } from './deliver.ts';
import { restartDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { checkEmergency } from './emergency.ts';
import { notOurs, placeFor } from './insert.ts';
import { claimOf, openQuestion } from './outage-link.ts';

const entranceOf = (a: repo.TaskAddress) => a.entrance?.trim() || null;

/** Обращение совпало с отключением и ждёт решения диспетчера. */
export const waitsCheck = (task: repo.Task): boolean => task.outage?.link === 'check' && task.status === 'new';

/** Ждёт проверки связи, а дом, подъезд или описание стали другими. */
export function needsRematch(task: repo.Task, address: repo.TaskAddress, description: string | null): boolean {
  const changed = description !== task.description || (address.houseId ?? null) !== (task.address.houseId ?? null) || entranceOf(address) !== entranceOf(task.address);
  return changed && waitsCheck(task);
}

export interface Rematched {
  service: Service;
  assigneeId: string | null;
}

/**
 * Исправленному обращению подходит отключение — связь с ним, снова на проверку диспетчеру. Не подходит, названа опасность или своя
 * неисправность — связь снята, дальше обычный ход: участок дома, доставка, подбор; срок от времени обращения остаётся.
 * Службу, которую выбрало не ядро, смена дома не меняет. count — пересчитать обращения по дому: дом уже занят вызывающим.
 */
export async function rematch(db: PoolClient, me: { orgId: string; userId: string | null }, before: repo.Task, address: repo.TaskAddress, description: string | null, count = true): Promise<Rematched> {
  const task = { ...before, address, description };
  const houseId = address.houseId ?? null;
  const claim = await claimOf(db, task);
  const found = await rematchOutage(db, task.outage!.id, claim);
  const wt = task.workTypeId ? await getWorkType(db, task.workTypeId) : null;
  const chosen = (await placeFor(db, wt, null, before.address.houseId ?? null)).service.id === task.serviceId;
  const service = chosen ? (await placeFor(db, wt, null, houseId)).service : (await getService(db, task.serviceId))!;
  const question = await openQuestion(db, task, service, wt);
  const attention = found && !notOurs(question) ? (found.overdue ? 'outage_overdue' : 'outage_check') : question;
  const outageId = found?.outage.id ?? null;
  if (outageId === task.outage!.id && service.id === task.serviceId && attention === task.attentionReason) return { service, assigneeId: null };

  const d = await deliveryOf(db, service, attention);
  await setMoved(db, task.id, service.id, outageId, d);
  const dispatch = d.dispatch && !isUrgent(task);
  if (outageId !== task.outage!.id) {
    const details = { from: task.outage!.id, outageId, attentionReason: d.attentionReason, ...(dispatch ? { dispatch } : {}) };
    await record(db, { orgId: me.orgId, actorId: me.userId, action: outageId ? 'tasks.outage_check' : 'tasks.outage_off', objectType: 'task', objectId: task.id, details });
  }
  await restartDispatch(db, me.orgId, me.userId, task.id, dispatch);
  if (count && !found && houseId) await checkEmergency(db, me.orgId, me.userId, { id: task.id, houseId, receivedAt: claim.at });
  return { service, assigneeId: d.assigneeId };
}
