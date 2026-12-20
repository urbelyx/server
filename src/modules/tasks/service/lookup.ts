import type { PoolClient } from 'pg';
import type { Principal } from '../../rights/index.ts';
import { getTask, type Task } from '../repo/tasks.ts';
import { allows, ensure } from './access.ts';
import { notVisible } from './moved.ts';

/** Задача для действия другого модуля: не видна — 404, нет права — 403. */
export async function taskForAction(db: PoolClient, me: Principal, id: string, permission: string): Promise<Task> {
  const task = await getTask(db, id);
  if (!task || !allows(me, 'tasks.view', task)) throw await notVisible(db, me, task);
  ensure(me, permission, task);
  return task;
}
