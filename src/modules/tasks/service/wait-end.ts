// Чем кончается ожидание, кроме «Продолжить»: действием с заявкой или начавшейся аварией. Утро дня возврата — wait-sweep.ts.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import type { Task } from '../repo/tasks.ts';
import { endPartnerWork } from '../repo/partner-works.ts';
import { clearWaitOver, endWait, waitingAmong, type WaitEnd } from '../repo/waits.ts';
import type { TaskStatus } from './rules.ts';

export interface After {
  status: TaskStatus;
  /** Новый исполнитель; не указан — прежний. */
  assigneeId?: string | null;
}

/** Как действие кончает ожидание; null — заявка ждёт дальше (отдали тому же человеку). */
export function endedBy(before: Pick<Task, 'status' | 'assigneeId'>, after: After): WaitEnd | null {
  if (after.status === 'done' || after.status === 'closed') return 'done';
  if (after.status === 'cancelled') return 'cancelled';
  if (after.status === 'new' || (after.assigneeId !== undefined && after.assigneeId !== before.assigneeId)) return 'moved';
  return after.status === 'in_progress' && before.status === 'assigned' ? 'returned' : null;
}

/** После действия человека с заявкой: лишнее ожидание кончить, пометку «день пришёл, а исполнителя нет» снять. Строка заявки уже занята. */
export async function settleWait(db: PoolClient, task: Task, after: After, by: string | null): Promise<void> {
  // Заявку сдали, закрыли или отменили — другой организации по ней делать больше нечего.
  if (task.partnerWork && ['done', 'closed', 'cancelled'].includes(after.status)) await endPartnerWork(db, task.id, 'closed', by);
  if (task.attentionReason === 'wait_over') await clearWaitOver(db, task.id);
  const how = task.wait && endedBy(task, after);
  if (how) await endWait(db, task.id, how, by);
}

/** Запись в историю о том, что ожидание кончилось само. В PROGRESS сигналов её нет: на вызовы влияет само ожидание, а не запись о нём. */
export const noteEnd = async (db: PoolClient, t: { orgId: string; taskId: string; actorId: string | null }, details: Record<string, unknown>): Promise<void> => {
  await record(db, { orgId: t.orgId, actorId: t.actorId, action: 'tasks.wait_ended', objectType: 'task', objectId: t.taskId, details });
};

/** По заявкам началась авария: ждать больше нельзя. */
export async function dropWaits(db: PoolClient, orgId: string, taskIds: string[]): Promise<void> {
  for (const taskId of await waitingAmong(db, taskIds)) {
    if (await endWait(db, taskId, 'danger', null)) await noteEnd(db, { orgId, taskId, actorId: null }, { endReason: 'danger' });
  }
}
