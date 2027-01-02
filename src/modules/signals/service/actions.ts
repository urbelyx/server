// Что делает с сигналом человек: принять, передать дальше, подтвердить аварию или снять пометку.
import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import { conflict, forbidden, notFound } from '../../../http/errors.ts';
import { namesOf } from '../../people/index.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { getOrgSettings, ruleOf } from '../../settings/index.ts';
import { releaseTriage as freeTask, resumeDispatch, takeTriage as claimTask } from '../../tasks/index.ts';
import { answered, takeNews } from '../repo/news.ts';
import { isRecipient } from '../repo/recipients.ts';
import { onShift } from '../repo/shifts.ts';
import * as repo from '../repo/signals.ts';
import { factsOf } from '../repo/sweep.ts';
import { groupTasks } from '../repo/triage.ts';
import { plus } from './clock.ts';
import { log, openAgain } from './engine.ts';
import { finish, type EmergencyEnd } from './finish.ts';
import { mayAccept, one } from './view.ts';

/** Сигнал под блокировкой. Чужой — «не найдено», закончился — отказ. */
async function lock(db: PoolClient, me: Principal, id: string): Promise<repo.SignalRow> {
  const s = await repo.lockSignal(db, id);
  const recipient = s ? s.acceptedBy === me.userId || (await isRecipient(db, s.id, me.userId)) : false;
  if (!s || !(recipient || mayAccept(me, s, recipient) || allowsService(me, 'tasks.view', s.serviceId))) throw notFound();
  // Принятое раньше можно передать дальше, даже если принять это сейчас уже нельзя.
  if (!mayAccept(me, s, recipient) && s.acceptedBy !== me.userId) throw forbidden();
  if (s.endedAt) throw conflict('Сигнал уже закончился', 'signal_ended');
  return s;
}

async function markAccepted(db: PoolClient, me: Principal, s: repo.SignalRow): Promise<void> {
  const now = new Date(await dbNow(db));
  const { signalRules } = await getOrgSettings(db);
  const { urgent } = await factsOf(db, s.taskId);
  const onDuty = (await onShift(db, [me.userId], now)).size > 0;
  await repo.accept(db, s.id, me.userId, onDuty, plus(now, ruleOf(signalRules, s.kind, urgent).controlMinutes));
  if (s.kind === 'emergency') {
    // Принял раньше, чем сигнал ушёл первой ступени: он увидел его на экране, звать снова не о чем.
    if (s.step < 0) await takeNews(db, s.subjectId);
    await answered(db, s.subjectId, now);
  }
  await log(db, me.orgId, me.userId, s, 'signal_accepted', { step: s.step, handoverFrom: s.handoverFrom });
}

export async function accept(db: PoolClient, me: Principal, id: string) {
  const s = await lock(db, me, id);
  if (s.acceptedBy === me.userId) return one(db, me, id);
  if (s.acceptedBy) {
    const name = (await namesOf(db, [s.acceptedBy])).get(s.acceptedBy) ?? 'другой сотрудник';
    throw conflict(`Сигнал уже принял ${name}`, 'already_accepted');
  }
  // Принять сигнал о неизвестной теме и взять задачу на разбор — одно и то же. Если права разбирать нет — только принять.
  if (s.kind === 'unclassified' && s.taskId && allowsService(me, 'tasks.assign', s.serviceId)) await claimTask(db, me, s.taskId);
  await markAccepted(db, me, s);
  return one(db, me, id);
}

const ctxOf = async (db: PoolClient, me: Principal) => ({ orgId: me.orgId, rules: (await getOrgSettings(db)).signalRules, now: new Date(await dbNow(db)) });

export async function release(db: PoolClient, me: Principal, id: string) {
  const s = await lock(db, me, id);
  if (!s.acceptedBy) throw conflict('Сигнал никто не принимал', 'not_accepted');
  if (s.acceptedBy !== me.userId && !allowsService(me, 'tasks.assign', s.serviceId)) throw forbidden();
  await openAgain(db, s, await ctxOf(db, me), 'released', me.userId);
  return one(db, me, id);
}

async function lockEmergency(db: PoolClient, me: Principal, id: string) {
  const s = await lock(db, me, id);
  if (s.kind !== 'emergency') throw conflict('Это действие только для аварии', 'not_emergency');
  const tasks = await groupTasks(db, s.subjectId);
  if (tasks.some((t) => !allowsService(me, 'tasks.assign', t.serviceId))) throw forbidden();
  return { s, tasks };
}

/** Авария подтверждена: новые обращения по ней больше никого не будят, но остаются отдельными задачами. */
export async function confirmEmergency(db: PoolClient, me: Principal, id: string) {
  const { s } = await lockEmergency(db, me, id);
  if (!s.confirmedAt) {
    await repo.confirm(db, id, me.userId);
    await log(db, me.orgId, me.userId, s, 'emergency_confirmed', {});
  }
  if (!s.acceptedBy) await markAccepted(db, me, s);
  return one(db, me, id);
}

/** Опасности больше нет: сигнал всей группы закончен, заявки идут дальше. Назвали не все опасности — сигнал держится об остальных. */
export async function resolveEmergency(db: PoolClient, me: Principal, id: string, end: EmergencyEnd) {
  const { s, tasks } = await lockEmergency(db, me, id);
  await finish(db, me, s, tasks.map((t) => t.id), 'resolved', end);
  return one(db, me, id);
}

/** Это была не авария: пометки сняты, заявки остаются. */
export async function dismissEmergency(db: PoolClient, me: Principal, id: string, end: EmergencyEnd) {
  const { s, tasks } = await lockEmergency(db, me, id);
  await finish(db, me, s, tasks.map((t) => t.id), 'dismissed', end);
  // Заявки, на которых опасностей не осталось, возвращаются в подбор; остальные resumeDispatch не трогает.
  for (const t of tasks) await resumeDispatch(db, me.orgId, me.userId, t.id);
  return one(db, me, id);
}

/** Взять задачу на разбор: вместе с ней принимается и её сигнал. */
export async function takeTriage(db: PoolClient, me: Principal, taskId: string, takeOver: boolean) {
  const s = await repo.openFor(db, 'unclassified', taskId);
  const task = await claimTask(db, me, taskId, takeOver);
  if (s && s.acceptedBy !== me.userId) await markAccepted(db, me, s);
  return task;
}

export async function releaseTriage(db: PoolClient, me: Principal, taskId: string) {
  const s = await repo.openFor(db, 'unclassified', taskId);
  const task = await freeTask(db, me, taskId);
  if (s?.acceptedBy) await openAgain(db, s, await ctxOf(db, me), 'released', me.userId);
  return task;
}
