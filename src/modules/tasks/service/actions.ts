import type { PoolClient } from 'pg';
import { conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { membershipOf } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/tasks.ts';
import { allows, ensure } from './access.ts';
import { nextStatus, type Action } from './rules.ts';

const PERMISSION: Record<Action, string> = {
  assign: 'tasks.assign',
  start: 'tasks.complete',
  complete: 'tasks.complete',
  confirm: 'tasks.confirm',
  cancel: 'tasks.cancel',
};

/** Общий ход любого действия: найти под блокировкой, проверить право и статус, изменить, записать в журнал. */
/** «Тихая» задача из прошлого — только учёт: в работу её не отдать, отменить можно. */
const QUIET_ALLOWED: Action[] = ['cancel'];

async function act(
  db: PoolClient,
  me: Principal,
  id: string,
  action: Action,
  change: (task: repo.Task) => Promise<Omit<repo.TaskChange, 'status'>>,
): Promise<repo.Task> {
  const task = await repo.getTaskForUpdate(db, id);
  if (!task || !allows(me, 'tasks.view', task)) throw notFound();
  ensure(me, PERMISSION[action], task);
  if (task.quiet && !QUIET_ALLOWED.includes(action)) throw conflict('Задача из прошлого — только учёт: её можно отменить, но не отдать в работу');
  const status = nextStatus(action, task.status);
  const extra = await change(task);
  await repo.updateTask(db, id, { status, ...extra });
  const details = { from: task.status, to: status, assigneeId: extra.assigneeId ?? null };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: `tasks.${action}`, objectType: 'task', objectId: id, details });
  return (await repo.getTask(db, id))!;
}

export function assign(db: PoolClient, me: Principal, id: string, assigneeId: string) {
  return act(db, me, id, 'assign', async (task) => {
    if (!(await membershipOf(db, assigneeId, task.serviceId))) {
      throw conflict('Исполнитель не состоит в службе задачи или неактивен');
    }
    return { assigneeId, needsAttention: false };
  });
}

export const start = (db: PoolClient, me: Principal, id: string) =>
  act(db, me, id, 'start', async () => ({ started: true }));

export const complete = (db: PoolClient, me: Principal, id: string, note?: string) =>
  act(db, me, id, 'complete', async () => ({ resultNote: note ?? null }));

export const confirm = (db: PoolClient, me: Principal, id: string) =>
  act(db, me, id, 'confirm', async () => ({ closed: true }));

export const cancel = (db: PoolClient, me: Principal, id: string, reason: string) =>
  act(db, me, id, 'cancel', async () => ({ cancelReason: reason, closed: true, needsAttention: false }));
