// Обращение во время отключения (решения владельца 23.12): диспетчер подтверждает связь или направляет на ремонт.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { afterLink, covers, sumOf, type Addition, type AfterLink, type Claim } from '../../outages/index.ts';
import type { Principal } from '../../rights/index.ts';
import { canonicalHouseId, isAreaService, placeOfHouse } from '../../houses/index.ts';
import { getService, type Service } from '../../services/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { additionsOf, linkedTo, setLinked, setRepair } from '../repo/outage-link.ts';
import * as repo from '../repo/tasks.ts';
import { ensure } from './access.ts';
import { checkVersion, lockVisible } from './actions.ts';
import { ensureNoDangerSaid, ensureNoEmergency } from './danger.ts';
import { deliveryOf } from './deliver.ts';
import { closeDispatch, restartDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { checkEmergency, lockHousesForRecheck, recheckEmergencyGroups } from './emergency.ts';
import { closeOpen } from './handover-note.ts';
import { notOurs } from './insert.ts';
import { keptCorrections } from './long-text.ts';
import { dueAt, statusRu } from './rules.ts';
import { settleWait } from './wait-end.ts';

const DAY_MIN = 24 * 60;

/** Где и когда случилось то, о чём обращение. */
export type Place = Pick<Claim, 'houseId' | 'entrance' | 'at'>;

async function placeOf(db: PoolClient, t: repo.Task): Promise<Place> {
  const houseId = t.address.houseId ? await canonicalHouseId(db, t.address.houseId) : null;
  return { houseId, entrance: t.address.entrance?.trim() || null, at: new Date(t.receivedAt).toISOString() };
}

/** Обращение глазами отключения. Слова — нынешние: описание и вид работ мог исправить человек; плюс то, что житель дописал. */
export async function claimOf(db: PoolClient, t: repo.Task): Promise<Claim> {
  return {
    ...(await placeOf(db, t)),
    hazard: t.hazard !== null, topics: [t.title, t.originalTopic], text: [t.description, ...(await keptCorrections(db, t.id))].filter(Boolean).join('\n') || null, place: t.address.text,
    added: sumOf(await additionsOf(db, t.id)),
  };
}

/**
 * Подтвердить связь: обращение закрывается без ремонта. verified сверяет обращение с отключением под блокировкой задачи — и у тех,
 * что отмечены при приёме: адрес и текст могли исправить; возвращает true, если решил человек с причиной.
 * Повтор для уже связанного с ним же — не ошибка (false).
 */
export async function linkToOutage(
  db: PoolClient, me: Principal, id: string, to: { outageId: string; version?: number; note?: string | null }, verified: (task: repo.Task) => Promise<boolean>,
): Promise<boolean> {
  const { outageId } = to;
  const task = await lockVisible(db, me, id);
  ensure(me, 'tasks.resolve', task);
  if (task.outage?.link === 'linked' && task.outage.id === outageId) return false;
  checkVersion(task, to.version);
  if (task.quiet) throw conflict('Задача из прошлого — только учёт', 'quiet_task');
  if (task.status !== 'new' && task.status !== 'assigned') throw conflict(`Задача ${statusRu(task.status)} — связать нельзя`, 'bad_status');
  const byHand = await verified(task);
  await ensureNoEmergency(db, id);
  await ensureNoDangerSaid(db, task, to.note);
  await setLinked(db, id, outageId);
  await settleWait(db, task, { status: 'closed' }, me.userId);
  await closeDispatch(db, me.orgId, me.userId, id, 'outage');
  await closeOpen(db, me, id);
  if (task.emergencyGroup) await recheckEmergencyGroups(db, [task.emergencyGroup]);
  const details = { from: task.status, to: 'closed', outageId, resolution: 'outage', ...(byHand ? { byHand } : {}) };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.outage_link', objectType: 'task', objectId: id, details });
  return true;
}

/** Что решить до ремонта: дом не наш или спорный, тема не распознана либо дом без участка — заявка остаётся у диспетчера. */
export async function openQuestion(db: PoolClient, task: repo.Task, service: Service, wt: WorkType | null): Promise<string | undefined> {
  const topic = wt ? undefined : 'unknown_topic';
  const houseId = task.address.houseId;
  if (!houseId || !(service.isDefault || (await isAreaService(db, service.id)))) return topic;
  const { attention } = await placeOfHouse(db, houseId, wt?.id ?? null);
  if (notOurs(attention)) return attention;
  return topic ?? (service.isDefault ? attention : undefined);
}

/** Направить на ремонт: и ждущее проверки, и уже подтверждённое (ошиблись или воды всё равно нет). */
export async function sendToRepair(db: PoolClient, me: Principal, id: string, expected?: number): Promise<repo.Task> {
  // Дом занимается раньше заявки, как у нового обращения.
  await lockHousesForRecheck(db, [(await repo.getTask(db, id))?.address.houseId ?? null]);
  const task = await lockVisible(db, me, id, expected);
  ensure(me, 'tasks.assign', task);
  const waiting = task.outage?.link === 'check' && task.status === 'new';
  const linked = task.outage?.link === 'linked' && task.status === 'closed';
  if (!waiting && !linked) throw conflict('Обращение не связано с отключением', 'no_outage');
  return reopen(db, me, task);
}

/** Снова в ход: на ремонт или, если указана пометка check, на проверку диспетчеру с той же связью. Номер и история прежние. */
async function reopen(db: PoolClient, by: { orgId: string; userId: string | null }, task: repo.Task, check: 'outage_check' | 'outage_overdue' | null = null): Promise<repo.Task> {
  const { id } = task;
  const outageId = task.outage!.id;
  const service = (await getService(db, task.serviceId))!;
  const wt = task.workTypeId ? await getWorkType(db, task.workTypeId) : null;
  const question = await openQuestion(db, task, service, wt);
  const d = await deliveryOf(db, service, check && !notOurs(question) ? check : question);
  const dispatch = d.dispatch && !isUrgent(task);
  // Ждавшее проверки сохраняет свой срок; закрытое начинается заново, иначе родилось бы просроченным.
  const due = task.status === 'new' ? new Date(task.dueAt).toISOString() : dueAt(new Date(), wt?.dueMinutes ?? DAY_MIN);
  await setRepair(db, id, d, due, check ? outageId : null);
  const details = {
    from: task.status, to: d.status, outageId, assigneeId: d.assigneeId, attentionReason: d.attentionReason, ...(dispatch ? { dispatch } : {}),
  };
  await record(db, { orgId: by.orgId, actorId: by.userId, action: check ? 'tasks.outage_check' : 'tasks.outage_repair', objectType: 'task', objectId: id, details });
  await restartDispatch(db, by.orgId, by.userId, id, dispatch);
  if (task.address.houseId && !check) {
    await checkEmergency(db, by.orgId, by.userId, { id, houseId: task.address.houseId, receivedAt: new Date(task.receivedAt).toISOString() });
  }
  return (await repo.getTask(db, id))!;
}

/**
 * Отключение, которым закрыли обращения, их больше не объясняет: его отменили либо исправили время, и жаловались не во время
 * него (covered — по-прежнему во время). Такие обращения возвращаются диспетчеру: жителю сказали, что мастер не нужен, и сам он
 * больше не напишет. Отключение уже занято вызывающим; дома и заявки — по порядку, как у списка связей.
 */
export async function reopenLinked(
  db: PoolClient, me: { orgId: string; userId: string | null }, outageId: string, covered: (where: Place) => boolean = () => false,
): Promise<number> {
  const list = await linkedTo(db, outageId);
  await lockHousesForRecheck(db, list.map((t) => t.houseId));
  let count = 0;
  for (const { id } of list) {
    const task = (await repo.getTaskForUpdate(db, id))!;
    if (task.status !== 'closed' || task.outage?.link !== 'linked' || task.outage.id !== outageId) continue;
    if (covered(await placeOf(db, task))) continue;
    await reopen(db, me, task, 'outage_check');
    count += 1;
  }
  return count;
}

/** Обращению, закрытому отключением, исправили адрес: на новом месте отключения тогда не было — связь снова проверяют. Дома и заявка заняты вызывающим. */
export async function reopenIfElsewhere(db: PoolClient, by: { orgId: string; userId: string | null }, task: repo.Task, address: repo.TaskAddress): Promise<repo.Task> {
  const elsewhere = !(await covers(db, task.outage!.id, await placeOf(db, { ...task, address })));
  return elsewhere ? reopen(db, by, task, 'outage_check') : task;
}

/**
 * Житель дописал к обращению, закрытому отключением. Опасность, своя неисправность, другой ресурс или воды нет и после
 * восстановления — то же обращение идёт в работу; непонятное ждёт диспетчера; то же самое и вежливость ничего не открывают.
 * Дом и заявка заняты вызывающим (lockForResident).
 */
export async function returnFromOutage(db: PoolClient, actorId: string | null, taskId: string, said: { about: Addition; danger: boolean }): Promise<AfterLink> {
  const task = (await repo.getTaskForUpdate(db, taskId))!;
  const { houseId, entrance } = await claimOf(db, task);
  const verdict = said.danger || !houseId ? 'repair' : await afterLink(db, task.outage!.id, { houseId, entrance }, said.about);
  if (verdict !== 'stays') await reopen(db, { orgId: task.orgId, userId: actorId }, task, verdict === 'repair' ? null : verdict);
  return verdict;
}

/** Пока связь с отключением не проверена, исполнителя не назначают: сначала решение диспетчера. */
export function ensureNotWaiting(task: repo.Task): void {
  if (task.outage?.link === 'check' && task.status === 'new') {
    throw conflict('Обращение ждёт проверки связи с отключением: подтвердите её или направьте на ремонт', 'outage_check');
  }
}
