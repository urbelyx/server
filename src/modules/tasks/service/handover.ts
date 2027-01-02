// Передача задачи между службами (решения владельца 23.12): просьба, ответ службы, решение диспетчера.
// Пока передачу не приняли, задача целиком у прежней службы: исполнитель, срок и подъём не меняются.
import type { PoolClient } from 'pg';
import { apart } from '../../../db/apart.ts';
import { badRequest, conflict, forbidden, fromDbError, notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { dutyChain, getService } from '../../services/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import * as repo from '../repo/handovers.ts';
import { getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { canAccept, canHandOver, settlesHandovers } from './access.ts';
import { lockVisible } from './actions.ts';
import { noticeDanger } from './danger.ts';
import { isUrgent } from './dispatch-rules.ts';
import { note, signal } from './handover-note.ts';
import { refuseArea } from './insert.ts';
import { ensureNotWaiting } from './outage-link.ts';
import { moveToService } from './move.ts';
import { statusRu } from './rules.ts';

const OPEN = ['new', 'assigned', 'in_progress'];
const MINUTE = 60_000;

/** reviewed — передаёт тот, кто вправе и вернуть сданную работу: ремонт после аварийной бригады уходит дальше без возврата на доработку. */
export function ensureMovable(task: Task, reviewed = false): void {
  if (task.quiet) throw conflict('Задача из прошлого — только учёт: её можно отменить, но не передать', 'quiet_task');
  if (!OPEN.includes(task.status) && !(reviewed && task.status === 'done')) throw conflict(`Задача ${statusRu(task.status)} — передать нельзя`, 'bad_status');
  ensureNotWaiting(task);
}

export interface HandoverInput {
  serviceId: string;
  reason: string;
  expectedVersion?: number;
}

/** Есть ли кому ответить: доступный начальник или заместитель. */
async function someoneAnswers(db: PoolClient, serviceId: string): Promise<boolean> {
  const chain = await dutyChain(db, serviceId);
  return [...chain.chiefs, ...chain.deputies].some((p) => p.available);
}

export async function request(db: PoolClient, me: Principal, taskId: string, input: HandoverInput): Promise<string> {
  const task = await lockVisible(db, me, taskId, input.expectedVersion);
  if (!canHandOver(me, task.serviceId)) throw forbidden();
  ensureMovable(task, canAccept(me, task));
  const service = await getService(db, input.serviceId);
  if (!service) throw badRequest('Служба не найдена');
  if (service.id === task.serviceId) throw conflict('Задача уже в этой службе', 'same_service');
  await refuseArea(db, service, task.address.houseId, task.workTypeId);
  if (await repo.lockOpen(db, taskId)) throw conflict('По этой заявке передача уже открыта', 'handover_open');
  const cause = (await repo.answeredBefore(db, taskId)) ? 'repeat' : (await someoneAnswers(db, service.id)) ? null : 'nobody';
  // Опасность могли назвать прямо в причине: тогда и срок ответа, и сообщение диспетчеру — аварийные.
  const danger = await noticeDanger(db, task, { said: input.reason });
  const emergency = danger !== null || isUrgent(task);
  const s = await getOrgSettings(db);
  const minutes = emergency ? s.handoverEmergencyMinutes : s.handoverMinutes;
  const row = { orgId: me.orgId, taskId, fromServiceId: task.serviceId, toServiceId: service.id, requestedBy: me.userId };
  const id = await repo.insertHandover(db, {
    ...row, state: cause ? 'dispute' : 'waiting', cause, reason: input.reason.trim(),
    respondBy: cause ? null : new Date(Date.now() + minutes * MINUTE).toISOString(), emergencyTold: emergency,
  }).catch((e) => Promise.reject(fromDbError(e) ?? e));
  await signal(db, me.orgId, { id, ...row }, taskId, cause ? 'dispute' : 'waiting');
  await note(db, me, { id, ...row }, taskId, 'requested', { cause, ...(danger ?? {}) });
  if (emergency && !cause) await note(db, me, { id, ...row }, taskId, 'emergency');
  return id;
}

/** Передача под блокировкой: сначала задача, потом передача. Уже закрыта — понятный отказ. */
async function lock(db: PoolClient, id: string): Promise<{ h: repo.Handover; task: Task }> {
  const seen = await repo.getHandover(db, id);
  if (!seen) throw notFound();
  const task = await getTaskForUpdate(db, seen.taskId);
  const h = await repo.lockOpen(db, seen.taskId);
  if (!task) throw notFound();
  if (!h || h.id !== id) throw conflict('На эту передачу уже ответили', 'handover_closed');
  return { h, task };
}

/** Чужую передачу не раскрываем: кто не видит ни одной из служб, получает «не найдено». */
async function lockAnswer(db: PoolClient, me: Principal, id: string, side: 'fromServiceId' | 'toServiceId') {
  const seen = await repo.getHandover(db, id);
  if (!seen || !(canHandOver(me, seen.fromServiceId) || canHandOver(me, seen.toServiceId) || settlesHandovers(me))) throw notFound();
  if (!canHandOver(me, seen[side])) throw forbidden();
  const both = await lock(db, id);
  if (both.h.state !== 'waiting') throw conflict('Вопрос уже решает диспетчер', 'handover_closed');
  return both;
}

export async function accept(db: PoolClient, me: Principal, id: string): Promise<void> {
  const { h, task } = await lockAnswer(db, me, id, 'toServiceId');
  ensureMovable(task, true);
  const service = (await getService(db, h.toServiceId))!;
  // За время ожидания дом могли признать чужим: тогда решает диспетчер.
  await refuseArea(db, service, task.address.houseId, task.workTypeId);
  await repo.setAnswer(db, id, 'accepted', { by: me.userId });
  await signal(db, me.orgId, h, task.id, 'accepted');
  await moveToService(db, me, task, { service, reason: h.reason, handoverId: id });
}

export async function decline(db: PoolClient, me: Principal, id: string, reason: string): Promise<void> {
  const { h, task } = await lockAnswer(db, me, id, 'toServiceId');
  await repo.setAnswer(db, id, 'dispute', { by: me.userId, reason: reason.trim(), cause: 'declined' });
  await signal(db, me.orgId, h, h.taskId, 'dispute');
  await note(db, me, h, h.taskId, 'declined', (await noticeDanger(db, task, { said: reason })) ?? {});
}

export async function withdraw(db: PoolClient, me: Principal, id: string): Promise<void> {
  const { h } = await lockAnswer(db, me, id, 'fromServiceId');
  await repo.setAnswer(db, id, 'withdrawn', { by: me.userId });
  await signal(db, me.orgId, h, h.taskId, 'withdrawn');
  await note(db, me, h, h.taskId, 'withdrawn');
}

/** Решение диспетчера окончательное: подтверждать его службе не нужно. */
export async function settle(db: PoolClient, me: Principal, id: string, input: { serviceId: string; reason: string }): Promise<void> {
  if (!settlesHandovers(me)) throw forbidden();
  const { h, task } = await lock(db, id);
  const service = await getService(db, input.serviceId);
  if (!service) throw badRequest('Служба не найдена');
  if (service.id !== task.serviceId) await refuseArea(db, service, task.address.houseId, task.workTypeId);
  const reason = input.reason.trim();
  await repo.setDecision(db, id, me.userId, service.id, reason);
  await signal(db, me.orgId, h, task.id, 'settled');
  if (service.id !== task.serviceId) {
    ensureMovable(task, true);
    await moveToService(db, me, task, { service, reason, handoverId: id, said: reason });
  } else await note(db, me, h, h.taskId, 'kept', { requestedBy: h.requestedBy, ...((await noticeDanger(db, task, { said: reason })) ?? {}) });
}

/** Диспетчер передаёт сам: открытую передачу этим решает, иначе оставляет запись о своей. */
export async function recordDirect(db: PoolClient, me: Principal, task: Task, serviceId: string, reason: string): Promise<string> {
  const open = await repo.lockOpen(db, task.id);
  if (open) {
    await repo.setDecision(db, open.id, me.userId, serviceId, reason);
    await signal(db, me.orgId, open, task.id, 'settled');
    return open.id;
  }
  return repo.insertHandover(db, {
    orgId: me.orgId, taskId: task.id, state: 'settled', cause: 'direct', fromServiceId: task.serviceId, toServiceId: serviceId, reason,
    requestedBy: me.userId, respondBy: null, emergencyTold: true,
  });
}

/** Служба не ответила в срок — решает диспетчер; задача стала «возможной аварией» — он узнаёт сразу. */
async function pastDue(db: PoolClient, orgId: string, now: Date, d: { taskId: string; late: boolean }): Promise<void> {
  const who = { orgId, userId: null };
  const h = await repo.lockOpen(db, d.taskId);
  if (h?.state !== 'waiting') return;
  if (d.late) {
    await repo.setAnswer(db, h.id, 'dispute', { by: null, cause: 'no_answer' });
    await signal(db, orgId, h, d.taskId, 'dispute');
    await note(db, who, h, d.taskId, 'dispute', { cause: 'no_answer' });
  } else {
    const { handoverEmergencyMinutes } = await getOrgSettings(db);
    await repo.setEmergencyTold(db, h.id, new Date(now.getTime() + handoverEmergencyMinutes * MINUTE).toISOString());
    await note(db, who, h, d.taskId, 'emergency');
  }
}

export async function checkDue(db: PoolClient, orgId: string, now: Date): Promise<number> {
  const due = await repo.lockDue(db, now);
  for (const d of due) await apart(db, `передача заявки ${d.taskId}`, () => pastDue(db, orgId, now, d));
  return due.length;
}
