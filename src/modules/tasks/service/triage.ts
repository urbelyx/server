// Разбор задачи с нераспознанной темой: одна задача — у одного диспетчера.
import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import { record, type JournalAction } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/tasks.ts';
import { setTriage } from '../repo/triage.ts';
import { ensure } from './access.ts';
import { lockVisible } from './actions.ts';

/** Задачу разбирает другой — указать вид работ или передать её нельзя, пока он не отпустит или её не заберут. */
export function checkTriage(me: Principal, task: repo.Task): void {
  if (task.triage && task.triage.by.id !== me.userId) {
    throw conflict(`Заявку уже разбирает ${task.triage.by.name}. Если нужно, возьмите её себе`, 'triage_taken');
  }
}

async function log(db: PoolClient, me: Principal, action: JournalAction, id: string, details: object): Promise<void> {
  await record(db, { orgId: me.orgId, actorId: me.userId, action, objectType: 'task', objectId: id, details: { ...details } });
}

export async function takeTriage(db: PoolClient, me: Principal, id: string, takeOver = false): Promise<repo.Task> {
  const task = await lockVisible(db, me, id);
  ensure(me, 'tasks.assign', task);
  if (task.status !== 'new' || task.quiet) throw conflict('На разбор берут только заявку в очереди', 'bad_status');
  if (!takeOver) checkTriage(me, task);
  if (task.triage?.by.id === me.userId) return task;
  await setTriage(db, id, me.userId);
  await log(db, me, 'tasks.triage', id, task.triage ? { takenFrom: task.triage.by.id } : {});
  return (await repo.getTask(db, id))!;
}

export async function releaseTriage(db: PoolClient, me: Principal, id: string): Promise<repo.Task> {
  const task = await lockVisible(db, me, id);
  ensure(me, 'tasks.assign', task);
  if (!task.triage) return task;
  await setTriage(db, id, null);
  await log(db, me, 'tasks.triage_release', id, { takenFrom: task.triage.by.id });
  return (await repo.getTask(db, id))!;
}
