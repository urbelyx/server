// Отложить заявку, продлить и продолжить раньше срока. Срок исполнения прежний, просрочка видна; «не взяли» и «просрочено» молчат (signals).
import type { PoolClient } from 'pg';
import { badRequest, conflict, HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { localTime } from '../../signals/index.ts';
import { getTask, type Task } from '../repo/tasks.ts';
import { bumpVersion, clearWaitOver, endWait, insertWait, type WaitReason } from '../repo/waits.ts';
import { allows, canHandOver } from './access.ts';
import { mayReview } from './acceptors.ts';
import { lockVisible } from './actions.ts';
import { dangersAbout, ensureNoEmergency } from './danger.ts';
import { addProgress } from './notes.ts';
import { statusRu } from './rules.ts';
import { noteEnd } from './wait-end.ts';

export interface WaitInput {
  reason: WaitReason;
  until: string;
  note?: string;
  expectedVersion?: number;
}

/** Дольше откладывает только начальник (U78: срок предварительный). */
const WORKER_DAYS = 30;
const LONGEST_DAYS = 366;
const DAY = 86_400_000;

/** Сколько дней от сегодняшнего числа организации до day. */
export const daysTo = (day: string, today: string): number => Math.round((Date.parse(day) - Date.parse(today)) / DAY);

/** Свою заявку — исполнитель; в своей службе — мастер, начальник, заместитель. Диспетчер за бригаду не откладывает (владелец, 25.12). */
const mayWait = (me: Principal, task: Task): boolean =>
  (task.assigneeId === me.userId && allows(me, 'tasks.complete', task)) || mayReview(me, task.serviceId);

async function lockForWait(db: PoolClient, me: Principal, id: string, version: number | undefined): Promise<Task> {
  const task = await lockVisible(db, me, id, version);
  if (!mayWait(me, task)) throw new HttpError(403, 'forbidden', 'Отложить заявку может её исполнитель, мастер или начальник службы');
  return task;
}

async function checkDay(db: PoolClient, me: Principal, task: Task, until: string): Promise<void> {
  const { signalRules } = await getOrgSettings(db);
  const days = daysTo(until, localTime(signalRules.workHours.timezone, new Date()).date);
  if (!(days >= 1)) throw badRequest('День возврата должен быть не раньше завтрашнего');
  if (days > LONGEST_DAYS) throw badRequest('День возврата слишком далёкий: не больше года');
  if (days > WORKER_DAYS && !canHandOver(me, task.serviceId)) {
    throw new HttpError(403, 'wait_too_long', `Дольше ${WORKER_DAYS} дней откладывает только начальник службы`);
  }
}

export async function setWait(db: PoolClient, me: Principal, id: string, i: WaitInput): Promise<Task> {
  const task = await lockForWait(db, me, id, i.expectedVersion);
  if (task.quiet) throw conflict('Задача из прошлого — только учёт', 'quiet_task');
  if (task.status !== 'assigned' && task.status !== 'in_progress') throw conflict(`Задача ${statusRu(task.status)} — отложить нельзя`, 'bad_status');
  await ensureNoEmergency(db, id);
  await checkDay(db, me, task, i.until);
  const note = i.note?.trim() || null;
  // Об опасности сказали вместо причины: слова не теряем, людей зовём, а откладывать такую заявку нельзя.
  if (note && (await dangersAbout(db, id, note, { resident: false })).length) {
    await addProgress(db, me, id, note);
    return (await getTask(db, id))!;
  }
  const was = task.wait;
  if (was && was.reason === i.reason && was.until === i.until && was.note === note) return task;
  if (was) await endWait(db, id, 'extended', me.userId);
  await insertWait(db, { orgId: me.orgId, taskId: id, reason: i.reason, until: i.until, note, by: me.userId });
  await clearWaitOver(db, id);
  await bumpVersion(db, id);
  const details = { reason: i.reason, until: i.until, extended: was !== null };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.wait', objectType: 'task', objectId: id, details });
  return (await getTask(db, id))!;
}

/** «Продолжить», не дожидаясь дня возврата. Уже не ждёт — не ошибка: день мог прийти, пока человек смотрел карточку. */
export async function resumeWait(db: PoolClient, me: Principal, id: string, version?: number): Promise<Task> {
  const task = await lockForWait(db, me, id, version);
  if (!(await endWait(db, id, 'returned', me.userId))) return task;
  await bumpVersion(db, id);
  await noteEnd(db, { orgId: me.orgId, taskId: id, actorId: me.userId }, { endReason: 'returned' });
  return (await getTask(db, id))!;
}
