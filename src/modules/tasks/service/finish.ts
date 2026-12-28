// «Выполнено» из карточки. Пока запрос ждал заявку, работника отключили — работа сама не сдаётся: написанное и снятое
// сохраняются отчётом и ждут ответственного (решение владельца 23.12).
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Principal } from '../../rights/index.ts';
import { looseOf } from '../repo/photos.ts';
import { getTask, type Task } from '../repo/tasks.ts';
import { complete, lockSeen } from './actions.ts';
import type { FieldResult } from './field-rules.ts';
import { create } from './reports.ts';
import { ensureStillWorking, leftMeanwhile } from './still-working.ts';

export interface Finish {
  note?: string;
  expectedVersion?: number;
  fieldResult?: FieldResult;
}

export async function finish(db: PoolClient, me: Principal, id: string, f: Finish): Promise<Task> {
  const task = await lockSeen(db, me, id);
  if (!(await leftMeanwhile(db, me))) return complete(db, me, id, f.note, f.expectedVersion, f.fieldResult);
  // Сохраняем только сдачу своей идущей работы; за других отключённый уже ничего не отмечает.
  if (task.assigneeId !== me.userId || !['assigned', 'in_progress'].includes(task.status)) await ensureStillWorking(db, me);
  const now = new Date().toISOString();
  await create(db, me, id, {
    id: randomUUID(), text: f.note ?? null, fieldResult: f.fieldResult, photoIds: await looseOf(db, id, me.userId),
    performedAt: now, composedAt: now, sentAt: now,
  });
  return (await getTask(db, id))!;
}
