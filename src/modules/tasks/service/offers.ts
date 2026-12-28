// Ответ исполнителя на предложение и то, что видит начальник (договор 0.39.0).
import type { PoolClient } from 'pg';
import { conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { enterOfferGate, getDispatchForUpdate, lockDispatch, offersOn, setComplexity, type DispatchRow } from '../repo/dispatch.ts';
import * as repo from '../repo/offers.ts';
import { getTask, getTaskForUpdate, updateTask, type Task } from '../repo/tasks.ts';
import { lockVisible } from './actions.ts';
import { ensure } from './access.ts';
import { noticeDanger } from './danger.ts';
import { afterAnswer, closeDispatch, dropUnfit, Round } from './dispatch.ts';
import { mine, UnfitError, unfitNow } from './open-tasks.ts';
import { statusRu } from './rules.ts';
import { ensureStillWorking } from './still-working.ts';

interface Offered { task: Task; dispatch: DispatchRow; offer: repo.OfferRow; on: boolean }

/**
 * Заявка под блокировкой и предложение, на которое отвечают. Чужое предложение — «не найдено», как любая чужая заявка.
 * Предложение прежнего подбора находится, но ответить на него нельзя (ensureOpen). Само предложение читается после
 * входа в раздачу: выключение, начатое раньше, уже отозвало его. alone — ответ изменит подбор, подборщик подождёт;
 * taking — берёт заявку: отключённый не возьмёт.
 */
async function lockOffer(db: PoolClient, me: Principal, id: string, offerId: string, how: { alone?: boolean; taking?: boolean }): Promise<Offered> {
  const task = await getTaskForUpdate(db, id);
  const dispatch = task ? await getDispatchForUpdate(db, id) : null;
  if (how.alone) await lockDispatch(db, me.orgId);
  await enterOfferGate(db, me.orgId);
  // До чтения предложения: отключение сотрудника отзывает его в своей транзакции.
  if (how.taking) await ensureStillWorking(db, me);
  const offer = dispatch ? await repo.offerOf(db, { id: offerId, taskId: id, personId: me.userId }) : null;
  if (!task || !dispatch || !offer) throw notFound();
  return { task, dispatch, offer, on: await offersOn(db, task.serviceId) };
}

function ensureOpen(o: Offered, me: Principal): void {
  if (o.task.assigneeId && o.task.assigneeId !== me.userId) throw conflict('Заявку уже взял другой исполнитель', 'already_taken');
  if (o.task.status !== 'new') throw conflict(`Заявка ${statusRu(o.task.status)} — ответить на предложение нельзя`, 'offer_closed');
  if (o.dispatch.emergency) throw conflict('Заявка стала аварийной — предложение отозвано', 'offer_closed');
  if (o.offer.cycle !== o.dispatch.cycle) throw conflict('Заявку изменили. Посмотрите новую карточку и ответьте ещё раз', 'offer_closed');
  if (o.offer.status === 'declined') throw conflict('Вы уже отказались от этой заявки', 'offer_declined');
  if (!o.on || o.offer.status !== 'offered' || o.dispatch.state === 'closed') throw conflict('Предложение отозвано', 'offer_closed');
}

/** Отозвать предложения заявки, которые больше не подходят, и сразу предложить следующему. */
export async function dropMine(db: PoolClient, me: Principal, id: string): Promise<void> {
  const task = await getTaskForUpdate(db, id);
  const dispatch = task?.status === 'new' ? await getDispatchForUpdate(db, id) : null;
  if (!dispatch || dispatch.state === 'closed') return;
  await lockDispatch(db, me.orgId);
  await enterOfferGate(db, me.orgId);
  await dropUnfit(new Round(db, me.orgId, new Date()), dispatch);
}

/** Кто первым принял — за тем заявка: второй ждёт блокировку строки и получает «уже взял другой». */
export async function accept(db: PoolClient, me: Principal, id: string, offerId: string): Promise<Task> {
  const o = await lockOffer(db, me, id, offerId, { taking: true });
  // Повтор своего принятия или заявку тем временем назначили мне же.
  if (o.task.assigneeId === me.userId) return o.task;
  ensureOpen(o, me);
  const why = await unfitNow(new Round(db, me.orgId, new Date()), me, o.task);
  if (why) throw new UnfitError(why);
  await repo.answerOffer(db, { id: offerId, status: 'accepted' });
  await updateTask(db, id, { status: 'assigned', assigneeId: me.userId, needsAttention: false });
  const details = { from: o.task.status, to: 'assigned', assigneeId: me.userId, offer: true };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.take', objectType: 'task', objectId: id, details });
  await closeDispatch(db, me.orgId, me.userId, id, 'taken');
  return (await getTask(db, id))!;
}

export async function decline(db: PoolClient, me: Principal, id: string, a: { offerId: string; reason: repo.DeclineReason; comment?: string }) {
  const o = await lockOffer(db, me, id, a.offerId, { alone: true });
  if (o.offer.status !== 'declined') {
    ensureOpen(o, me);
    await repo.answerOffer(db, { id: a.offerId, status: 'declined', reason: a.reason, comment: a.comment });
    // Пояснение в журнал не пишется: в свободном тексте могут быть личные сведения.
    // Но слова об опасности поднимают тревогу: подбор тогда закрыт, следующему заявку не предлагаем.
    const danger = await noticeDanger(db, o.task, { said: a.comment });
    const details = { ...(danger ?? {}), personIds: [me.userId], reason: a.reason, cycle: o.dispatch.cycle };
    await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.offer_declined', objectType: 'task', objectId: id, details });
    if (!danger) await afterAnswer(new Round(db, me.orgId, new Date()), o.dispatch);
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
