// Задача из обращения внешней системы (звонок, записанный её диспетчером). Правила — docs в README модуля.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { insertPlanned, resolveService } from './insert.ts';
import { dueAt } from './rules.ts';

export type CallState = 'open' | 'transferred' | 'dispatcher_closed' | 'finished' | 'cancelled';

/**
 * Состояния, при которых работа ещё нужна. dispatcher_closed тоже здесь: у ИРКЦ так оформляют
 * и устную передачу аварийной или электрослужбе — закрывать сразу нельзя, иначе работа потеряется
 * (до решения владельца, что делать с настоящими консультациями).
 */
const WORK_STATES: CallState[] = ['open', 'transferred', 'dispatcher_closed'];

export interface CallTaskInput {
  /** Ключ источника: подключение и ключ записи, например `accounting:12345`. */
  sourceId: string;
  receivedAt: string;
  workTypeId: string | null;
  /** Служба из словаря служб внешней системы, если код известен. */
  serviceId: string | null;
  topicLabel: string;
  text: string | null;
  address: repo.TaskAddress;
  applicantPhone: string | null;
  externalDueAt: string | null;
  state: CallState;
}

export type CallOutcome = { taskId: string; result: 'created' | 'updated' | 'unchanged' | 'attached' };

const DAY_MIN = 24 * 60;
const REPEAT_WINDOW_MS = 24 * 3600_000;
const OPEN = ['new', 'assigned', 'in_progress'];

/** Новая задача из обращения: вид работ по словарю тем, срок по нашему виду работ. */
async function createFromCall(db: PoolClient, orgId: string, actorId: string, c: CallTaskInput): Promise<string> {
  const wt = c.workTypeId ? await getWorkType(db, c.workTypeId) : null;
  const service = await resolveService(db, wt, c.serviceId);
  const received = new Date(c.receivedAt);
  const finalStatus = WORK_STATES.includes(c.state) ? undefined : c.state === 'cancelled' ? 'cancelled' : 'closed';
  return insertPlanned(db, orgId, actorId, {
    workTypeId: wt?.id ?? null, service, title: wt?.title ?? c.topicLabel, description: c.text, address: c.address,
    applicantPhone: c.applicantPhone, source: { kind: 'call', externalId: c.sourceId },
    dueAt: wt ? dueAt(received, wt.dueMinutes) : (c.externalDueAt ?? dueAt(received, DAY_MIN)),
    externalDueAt: c.externalDueAt, finalStatus, attention: wt ? undefined : 'unknown_topic',
  });
}

/** Изменение внешней записи: завершена или отменена там — закрываем или отменяем у нас открытую задачу. */
async function applyState(db: PoolClient, orgId: string, actorId: string, task: repo.Task, state: CallState): Promise<boolean> {
  const open = OPEN.includes(task.status);
  if (WORK_STATES.includes(state) || !(open || (state === 'finished' && task.status === 'done'))) return false;
  const change: repo.TaskChange =
    state === 'cancelled'
      ? { status: 'cancelled', cancelReason: 'Отменена во внешней системе', closed: true, needsAttention: false }
      : { status: 'closed', closed: true, needsAttention: false };
  await repo.updateTask(db, task.id, change);
  const details = { from: task.status, to: change.status, externalState: state };
  await record(db, { orgId, actorId, action: 'tasks.source_changed', objectType: 'task', objectId: task.id, details });
  return true;
}

/**
 * Принять обращение. taskId — задача, уже связанная с этим обращением (повторная присылка).
 * Повтор по тому же дому и виду работ в течение суток прикрепляется к открытой задаче, новой не будет.
 */
export async function taskFromCall(
  db: PoolClient,
  orgId: string,
  actorId: string,
  c: CallTaskInput,
  taskId: string | null,
): Promise<CallOutcome> {
  if (taskId) {
    const task = await repo.getTaskForUpdate(db, taskId);
    if (!task || task.source.externalId !== c.sourceId) return { taskId, result: 'unchanged' };
    const due = await repo.setExternalDue(db, taskId, c.externalDueAt);
    const state = await applyState(db, orgId, actorId, task, c.state);
    return { taskId, result: due || state ? 'updated' : 'unchanged' };
  }
  const houseId = c.address.houseId ?? null;
  if (houseId && c.workTypeId && WORK_STATES.includes(c.state)) {
    const since = new Date(Date.parse(c.receivedAt) - REPEAT_WINDOW_MS).toISOString();
    const repeat = await repo.findOpenRepeat(db, houseId, c.workTypeId, since);
    if (repeat) {
      const details = { source: c.sourceId };
      await record(db, { orgId, actorId, action: 'tasks.repeat_attached', objectType: 'task', objectId: repeat, details });
      return { taskId: repeat, result: 'attached' };
    }
  }
  return { taskId: await createFromCall(db, orgId, actorId, c), result: 'created' };
}
