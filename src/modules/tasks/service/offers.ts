// Ответ исполнителя на предложение и то, что видит начальник (договор 0.39.0).
import type { PoolClient } from 'pg';
import { conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { membershipOf } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getDispatchForUpdate, lockDispatch, type DispatchRow } from '../repo/dispatch.ts';
import * as repo from '../repo/offers.ts';
import { getTask, getTaskForUpdate, setComplexity, updateTask, type Task } from '../repo/tasks.ts';
import { lockVisible } from './actions.ts';
import { ensure } from './access.ts';
import { afterDecline, closeDispatch, Round } from './dispatch.ts';
import { statusRu } from './rules.ts';

export const mine = async (db: PoolClient, me: Principal) => ({ items: await repo.myOffers(db, me.userId) });

interface Offered { task: Task; dispatch: DispatchRow; status: repo.OfferStatus }

/** Заявка под блокировкой и моё предложение текущего подбора. Не предлагали — «не найдено», как любая чужая заявка. */
async function lockOffer(db: PoolClient, me: Principal, id: string): Promise<Offered> {
  const task = await getTaskForUpdate(db, id);
  const dispatch = task ? await getDispatchForUpdate(db, id) : null;
  const status = dispatch ? (await repo.offersOf(db, id, dispatch.cycle)).find((o) => o.personId === me.userId)?.status : undefined;
  if (!task || !dispatch || !status) throw notFound();
  return { task, dispatch, status };
}

function ensureOpen(o: Offered, me: Principal): void {
  if (o.task.assigneeId && o.task.assigneeId !== me.userId) throw conflict('Заявку уже взял другой исполнитель', 'already_taken');
  if (o.task.status !== 'new') throw conflict(`Заявка ${statusRu(o.task.status)} — ответить на предложение нельзя`, 'offer_closed');
  if (o.status === 'declined') throw conflict('Вы уже отказались от этой заявки', 'offer_declined');
  if (o.status !== 'offered' || o.dispatch.state === 'closed') throw conflict('Предложение отозвано', 'offer_closed');
}

/** Кто первым принял — за тем заявка: второй ждёт блокировку строки и получает «уже взял другой». */
export async function accept(db: PoolClient, me: Principal, id: string): Promise<Task> {
  const o = await lockOffer(db, me, id);
  // Повтор своего принятия или заявку тем временем назначили мне же.
  if (o.task.assigneeId === me.userId) return o.task;
  ensureOpen(o, me);
  if (!(await membershipOf(db, me.userId, o.task.serviceId))) throw conflict('Вы больше не состоите в службе этой заявки', 'not_in_service');
  await repo.answerOffer(db, { taskId: id, cycle: o.dispatch.cycle, personId: me.userId, status: 'accepted' });
  await updateTask(db, id, { status: 'assigned', assigneeId: me.userId, needsAttention: false });
  const details = { from: o.task.status, to: 'assigned', assigneeId: me.userId, offer: true };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.take', objectType: 'task', objectId: id, details });
  await closeDispatch(db, me.orgId, me.userId, id, 'taken');
  return (await getTask(db, id))!;
}

export async function decline(db: PoolClient, me: Principal, id: string, reason: repo.DeclineReason, comment?: string) {
  const o = await lockOffer(db, me, id);
  if (o.status !== 'declined') {
    ensureOpen(o, me);
    await lockDispatch(db, me.orgId);
    await repo.answerOffer(db, { taskId: id, cycle: o.dispatch.cycle, personId: me.userId, status: 'declined', reason, comment });
    // Пояснение в журнал не пишется: в свободном тексте могут быть личные сведения.
    const details = { personIds: [me.userId], reason, cycle: o.dispatch.cycle };
    await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.offer_declined', objectType: 'task', objectId: id, details });
    await afterDecline(new Round(db, me.orgId, new Date()), o.dispatch);
  }
  return mine(db, me);
}

/** Кому предложена заявка — тем, кто назначает исполнителя. */
export async function offersOfTask(db: PoolClient, me: Principal, id: string) {
  const task = await getTask(db, id);
  if (!task) throw notFound();
  ensure(me, 'tasks.assign', task);
  return { items: await repo.taskOffers(db, id) };
}

const OPEN = ['new', 'assigned', 'in_progress'];

/** Поправить сложность одной заявки: диспетчер или начальник службы (право tasks.resolve есть только у них). */
export async function complexity(db: PoolClient, me: Principal, id: string, value: number | null): Promise<Task> {
  const task = await lockVisible(db, me, id);
  ensure(me, 'tasks.resolve', task);
  if (!OPEN.includes(task.status)) throw conflict(`Заявка ${statusRu(task.status)} — сложность не меняется`, 'task_closed');
  await setComplexity(db, id, value);
  const after = (await getTask(db, id))!;
  if (after.complexity !== task.complexity || after.complexityManual !== task.complexityManual) {
    const details = { from: task.complexity, to: after.complexity, manual: after.complexityManual };
    await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.complexity', objectType: 'task', objectId: id, details });
  }
  return after;
}
