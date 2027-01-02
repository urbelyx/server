import type { PoolClient } from 'pg';
import { conflict, forbidden, HttpError } from '../../../http/errors.ts';
import { lastActionAt, lastActorOf, record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { acceptedAs } from '../../services/index.ts';
import { lockSubject } from '../repo/dangers.ts';
import { workClaimed } from '../repo/claimed.ts';
import * as repo from '../repo/tasks.ts';
import { canAccept, canView, ensure, inQueue } from './access.ts';
import { closeOpen } from './handover-note.ts';
import { ensureNoDangerSaid, ensureNoEmergency, noticeDanger, passDangers } from './danger.ts';
import { closeDispatch } from './dispatch.ts';
import { notVisible } from './moved.ts';
import { ensureSelfTake } from './open-tasks.ts';
import { keepNote, keepReportNote, type ReportNote } from './notes.ts';
import { ensureNotWaiting } from './outage-link.ts';
import { ensurePerformer } from './performers.ts';
import { fieldWorkOf, saveResult } from '../repo/field-work.ts';
import { checkResult, type FieldResult } from './field-rules.ts';
import { nextStatus, type Action } from './rules.ts';
import { ensureStillWorking } from './still-working.ts';
import { settleWait } from './wait-end.ts';

const NO_KEY = { action: '', key: '' };

const PERMISSION: Record<Exclude<Action, 'take'>, string> = {
  assign: 'tasks.assign',
  start: 'tasks.complete',
  complete: 'tasks.complete',
  confirm: 'tasks.confirm',
  return: 'tasks.confirm',
  resolve: 'tasks.resolve',
  cancel: 'tasks.cancel',
};

/** «Тихая» задача из прошлого — только учёт: в работу её не отдать, отменить можно. */
const QUIET_ALLOWED: Action[] = ['cancel'];
/** Пока связь с отключением не проверена, задачу можно только отменить или закрыть без выезда. */
const OUTAGE_ALLOWED: Action[] = ['cancel', 'resolve'];

/** Работа сдана или задача закрыта: просьба о передаче другой службе теряет смысл. */
const FINAL: repo.Task['status'][] = ['done', 'closed', 'cancelled'];

/** Задачу уже изменил другой: человек видел старую версию. */
export function checkVersion(task: repo.Task, expected: number | undefined): void {
  if (expected !== undefined && expected !== task.version) {
    throw conflict('Задачу уже изменили, пока вы её смотрели. Обновите карточку и повторите', 'stale_version');
  }
}

/** Задача под блокировкой; не видна — «не найдено». */
export async function lockSeen(db: PoolClient, me: Principal, id: string): Promise<repo.Task> {
  const task = await repo.getTaskForUpdate(db, id);
  if (!task || !canView(me, task)) throw await notVisible(db, me, task);
  return task;
}

/** То же для действия: человека тем временем отключили или версия не та — отказ. */
export async function lockVisible(db: PoolClient, me: Principal, id: string, expected?: number): Promise<repo.Task> {
  const task = await lockSeen(db, me, id);
  await ensureStillWorking(db, me);
  checkVersion(task, expected);
  return task;
}

/** «Взять себе»: задача своей службы. Если её уже взяли — понятный отказ, а не «не найдено». */
async function lockForTake(db: PoolClient, me: Principal, id: string, expected?: number): Promise<repo.Task> {
  const task = await repo.getTaskForUpdate(db, id);
  await ensureStillWorking(db, me);
  if (!task || !me.memberships.some((m) => m.serviceId === task.serviceId)) throw await notVisible(db, me, task);
  if (task.assigneeId && task.assigneeId !== me.userId) throw conflict('Задачу уже взял или назначили другому', 'already_taken');
  checkVersion(task, expected);
  if (task.assigneeId === me.userId) return task;
  if (!inQueue(me, task)) throw forbidden();
  await ensureSelfTake(db, me, task);
  return task;
}

function ensureAction(me: Principal, action: Action, task: repo.Task): void {
  if ((action === 'confirm' || action === 'return') && !canAccept(me, task)) throw forbidden();
  if (action !== 'take') ensure(me, PERMISSION[action], task);
}

/** Общий ход любого действия: найти под блокировкой, проверить право, версию и статус, изменить, записать в журнал. */
async function act(
  db: PoolClient,
  me: Principal,
  id: string,
  action: Action,
  expected: number | undefined,
  change: (task: repo.Task) => Promise<Omit<repo.TaskChange, 'status'>>,
  /** Что человек написал к действию: в этом тоже может быть опасность. */
  said?: string,
): Promise<repo.Task> {
  const task = action === 'take' ? await lockForTake(db, me, id, expected) : await lockVisible(db, me, id, expected);
  ensureAction(me, action, task);
  if (task.quiet && !QUIET_ALLOWED.includes(action)) {
    throw conflict('Задача из прошлого — только учёт: её можно отменить, но не отдать в работу', 'quiet_task');
  }
  if (!OUTAGE_ALLOWED.includes(action)) ensureNotWaiting(task);
  const status = nextStatus(action, task.status);
  const extra = await change(task);
  const danger = said ? await noticeDanger(db, task, { said, source: action === 'complete' ? 'report' : 'staff' }) : null;
  await repo.updateTask(db, id, { status, ...extra });
  await settleWait(db, task, { status, assigneeId: extra.assigneeId }, me.userId);
  if (FINAL.includes(status)) await closeOpen(db, me, id);
  const basis = action === 'confirm' || action === 'return' ? { as: await acceptedAs(db, me, task.serviceId) } : {};
  const details = { ...basis, ...(danger ?? {}), from: task.status, to: status, assigneeId: extra.assigneeId ?? task.assigneeId, resolution: extra.resolution ?? null };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: `tasks.${action}`, objectType: 'task', objectId: id, details });
  // Назначили вручную, взяли или закрыли — предложения остальных исчезают в той же транзакции.
  if (task.status === 'new') await closeDispatch(db, me.orgId, me.userId, id, action);
  return (await repo.getTask(db, id))!;
}

type V = number | undefined;

export function assign(db: PoolClient, me: Principal, id: string, assigneeId: string, v?: V) {
  return act(db, me, id, 'assign', v, async (task) => {
    await ensurePerformer(db, task.serviceId, assigneeId);
    return { assigneeId, needsAttention: false };
  });
}

/** Взять себе задачу из очереди своей службы. */
export const take = (db: PoolClient, me: Principal, id: string, v?: V) =>
  act(db, me, id, 'take', v, async () => ({ assigneeId: me.userId, needsAttention: false }));

export const start = (db: PoolClient, me: Principal, id: string, v?: V) =>
  act(db, me, id, 'start', v, async () => ({ started: true }));

/** Выполнено. У задачи по электроэнергии обязателен результат электромонтёра (показание, пломба). */
export const complete = (db: PoolClient, me: Principal, id: string, note?: string, v?: V, field?: FieldResult, report?: ReportNote) =>
  act(db, me, id, 'complete', v, async () => {
    const work = await fieldWorkOf(db, id);
    if (work) await saveResult(db, id, checkResult(work.kind, field));
    if (report) await keepReportNote(db, me.orgId, id, report);
    else await keepNote(db, me, id, 'complete', note);
    return { resultNote: note ?? null };
    // Слова отчёта с телефона учтены, когда он пришёл (report-danger.ts): второй раз о том же не зовём.
  }, report ? undefined : note);

/** Свою работу не принимает никто: ни исполнитель, ни тот, кто сам отметил её выполненной. */
async function ensureNotOwnWork(db: PoolClient, me: Principal, task: repo.Task): Promise<void> {
  if (task.assigneeId === me.userId || (await lastActorOf(db, 'task', task.id, 'tasks.complete')) === me.userId) {
    throw new HttpError(403, 'own_work', 'Свою работу принять нельзя: её должен принять другой ответственный');
  }
}

export const confirm = (db: PoolClient, me: Principal, id: string, v?: V) =>
  act(db, me, id, 'confirm', v, async (task) => {
    await ensureNotOwnWork(db, me, task);
    await ensureNoEmergency(db, id);
    return { closed: true, needsAttention: false };
  });

/** Вернуть выполненную задачу тому же исполнителю с причиной. */
export const returnTask = (db: PoolClient, me: Principal, id: string, reason: string, v?: V) =>
  act(db, me, id, 'return', v, async () => {
    await keepNote(db, me, id, 'return', reason);
    return { returnReason: reason };
  }, reason);

/**
 * По заявке уже был отчёт о работе или работает либо закончила организация: «без выезда» закрыло бы её в обход приёмки.
 * Поэтому закрывает только тот, кто принимает работу, и не свою (решения владельца 23.12 о приёмке и 25.12.2026 о подрядчике).
 */
async function ensureNotPastAcceptance(db: PoolClient, me: Principal, task: repo.Task): Promise<void> {
  const worked = (await lastActionAt(db, 'task', [task.id], ['tasks.complete'], NO_KEY)).size > 0 || (await workClaimed(db, task.id));
  if (!worked) return;
  if (!canAccept(me, task)) {
    throw new HttpError(403, 'needs_acceptance', 'По заявке уже работали: закрыть её без выезда может начальник службы или его заместитель');
  }
  await ensureNotOwnWork(db, me, task);
}

/** Закрыть без выезда: консультация или решено по телефону. */
export const resolve = (db: PoolClient, me: Principal, id: string, kind: repo.ResolutionKind, note: string, v?: V) =>
  act(db, me, id, 'resolve', v, async (task) => {
    await ensureNotPastAcceptance(db, me, task);
    await ensureNoEmergency(db, id);
    await ensureNoDangerSaid(db, task, note);
    return { resolution: kind, resultNote: note, closed: true, needsAttention: false };
  });

export async function cancel(db: PoolClient, me: Principal, id: string, reason: string, v?: V) {
  await lockSubject(db, id);
  return act(db, me, id, 'cancel', v, async (task) => {
    await passDangers(db, me, task, reason);
    await ensureNoDangerSaid(db, task, reason);
    return { cancelReason: reason, closed: true, needsAttention: false };
  });
}
