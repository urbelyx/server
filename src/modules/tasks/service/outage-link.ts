// Обращение во время отключения (решения владельца 23.12): диспетчер подтверждает связь или направляет на ремонт.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { isAreaService, placeOfHouse } from '../../houses/index.ts';
import { getService, type Service } from '../../services/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { setLinked, setRepair } from '../repo/outage-link.ts';
import * as repo from '../repo/tasks.ts';
import { ensure } from './access.ts';
import { lockVisible } from './actions.ts';
import { deliveryOf } from './deliver.ts';
import { closeDispatch, isUrgent, restartDispatch } from './dispatch.ts';
import { checkEmergency, recheckEmergencyGroups } from './emergency.ts';
import { closeOpen } from './handover-note.ts';
import { notOurs } from './insert.ts';
import { dueAt, statusRu } from './rules.ts';

const DAY_MIN = 24 * 60;

/**
 * Подтвердить связь. covers — относится ли обращение к этому отключению; у отмеченных при приёме уже проверено.
 * Повтор для уже связанного с ним же — не ошибка.
 */
export async function linkToOutage(
  db: PoolClient, me: Principal, id: string, outageId: string, covers: (houseId: string | null, receivedAt: string) => boolean,
): Promise<void> {
  const task = await lockVisible(db, me, id);
  ensure(me, 'tasks.resolve', task);
  if (task.outage?.link === 'linked' && task.outage.id === outageId) return;
  if (task.quiet) throw conflict('Задача из прошлого — только учёт', 'quiet_task');
  if (task.status !== 'new' && task.status !== 'assigned') throw conflict(`Задача ${statusRu(task.status)} — связать нельзя`, 'bad_status');
  if (task.outage?.id !== outageId && !covers(task.address.houseId ?? null, task.receivedAt)) {
    throw conflict('Обращение не относится к этому отключению: другой дом или другое время', 'not_covered');
  }
  await setLinked(db, id, outageId);
  await closeDispatch(db, me.orgId, me.userId, id, 'outage');
  await closeOpen(db, me, id);
  if (task.emergencyGroup) await recheckEmergencyGroups(db, [task.emergencyGroup]);
  const details = { from: task.status, to: 'closed', outageId, resolution: 'outage' };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.outage_link', objectType: 'task', objectId: id, details });
}

/** Что решить до ремонта: тема не распознана либо дом не наш, спорный или без участка — заявка остаётся у диспетчера. */
async function openQuestion(db: PoolClient, task: repo.Task, service: Service, wt: WorkType | null): Promise<string | undefined> {
  if (!wt) return 'unknown_topic';
  const houseId = task.address.houseId;
  if (!houseId || !(service.isDefault || (await isAreaService(db, service.id)))) return undefined;
  const { attention } = await placeOfHouse(db, houseId, wt.id);
  return service.isDefault || notOurs(attention) ? attention : undefined;
}

/** Направить на ремонт: и ждущее проверки, и уже подтверждённое (ошиблись или воды всё равно нет). */
export async function sendToRepair(db: PoolClient, me: Principal, id: string, expected?: number): Promise<repo.Task> {
  const task = await lockVisible(db, me, id, expected);
  ensure(me, 'tasks.assign', task);
  const waiting = task.outage?.link === 'check' && task.status === 'new';
  const linked = task.outage?.link === 'linked' && task.status === 'closed';
  if (!waiting && !linked) throw conflict('Обращение не связано с отключением', 'no_outage');
  const service = (await getService(db, task.serviceId))!;
  const wt = task.workTypeId ? await getWorkType(db, task.workTypeId) : null;
  const d = await deliveryOf(db, service, await openQuestion(db, task, service, wt));
  const dispatch = d.dispatch && !isUrgent(task);
  // Ждавшее проверки сохраняет свой срок; закрытое начинается заново, иначе родилось бы просроченным.
  const due = waiting ? new Date(task.dueAt).toISOString() : dueAt(new Date(), wt?.dueMinutes ?? DAY_MIN);
  await setRepair(db, id, d, due);
  const details = { from: task.status, to: d.status, outageId: task.outage!.id, assigneeId: d.assigneeId, attentionReason: d.attentionReason, ...(dispatch ? { dispatch } : {}) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.outage_repair', objectType: 'task', objectId: id, details });
  await restartDispatch(db, me.orgId, me.userId, id, dispatch);
  if (task.address.houseId) {
    await checkEmergency(db, me.orgId, me.userId, { id, houseId: task.address.houseId, receivedAt: new Date(task.receivedAt).toISOString() });
  }
  return (await repo.getTask(db, id))!;
}

/** Пока связь с отключением не проверена, исполнителя не назначают: сначала решение диспетчера. */
export function ensureNotWaiting(task: repo.Task): void {
  if (task.outage?.link === 'check' && task.status === 'new') {
    throw conflict('Обращение ждёт проверки связи с отключением: подтвердите её или направьте на ремонт', 'outage_check');
  }
}
