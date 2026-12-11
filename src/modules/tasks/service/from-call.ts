// Задача из обращения внешней системы (звонок, записанный её диспетчером). Правила — в README модуля.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { insertPlanned, resolveService } from './insert.ts';
import { dueAt } from './rules.ts';

export type CallState = 'open' | 'transferred' | 'dispatcher_closed' | 'finished' | 'cancelled';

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

/**
 * Задача создаётся всегда. Сразу закрытой — если вид работ-уведомление или если диспетчер закрыл запись сам
 * и в настройках стоит галочка «учитывать отметку». finished и cancelled задачу не закрывают — только показ.
 */
async function closesAtOnce(db: PoolClient, wt: WorkType | null, state: CallState): Promise<boolean> {
  if (wt?.notification) return true;
  return state === 'dispatcher_closed' && (await getOrgSettings(db)).honorDispatcherClosed;
}

/** Новая задача из обращения: вид работ по словарю тем, срок по нашему виду работ от времени звонка. */
async function createFromCall(
  db: PoolClient,
  orgId: string,
  actorId: string,
  c: CallTaskInput,
  wt: WorkType | null,
  closed: boolean,
): Promise<string> {
  const service = await resolveService(db, wt, c.serviceId);
  const received = new Date(c.receivedAt);
  return insertPlanned(db, orgId, actorId, {
    workTypeId: wt?.id ?? null, service, title: wt?.title ?? c.topicLabel, description: c.text, address: c.address,
    applicantPhone: c.applicantPhone, source: { kind: 'call', externalId: c.sourceId },
    dueAt: wt ? dueAt(received, wt.dueMinutes) : (c.externalDueAt ?? dueAt(received, DAY_MIN)),
    externalDueAt: c.externalDueAt, externalState: c.state, finalStatus: closed ? 'closed' : undefined,
    attention: wt ? undefined : 'unknown_topic',
  });
}

/**
 * Принять обращение. taskId — задача, уже связанная с этим обращением (повторная присылка):
 * у неё обновляются только срок и состояние внешней системы — для показа рядом.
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
    const task = await repo.getTask(db, taskId);
    if (!task || task.source.externalId !== c.sourceId) return { taskId, result: 'unchanged' };
    const changed = await repo.setExternal(db, taskId, { externalDueAt: c.externalDueAt, externalState: c.state });
    return { taskId, result: changed ? 'updated' : 'unchanged' };
  }
  const wt = c.workTypeId ? await getWorkType(db, c.workTypeId) : null;
  const closed = await closesAtOnce(db, wt, c.state);
  const houseId = c.address.houseId ?? null;
  if (houseId && wt && !closed) {
    const since = new Date(Date.parse(c.receivedAt) - REPEAT_WINDOW_MS).toISOString();
    const repeat = await repo.findOpenRepeat(db, houseId, wt.id, since);
    if (repeat) {
      const details = { source: c.sourceId };
      await record(db, { orgId, actorId, action: 'tasks.repeat_attached', objectType: 'task', objectId: repeat, details });
      return { taskId: repeat, result: 'attached' };
    }
  }
  return { taskId: await createFromCall(db, orgId, actorId, c, wt, closed), result: 'created' };
}
