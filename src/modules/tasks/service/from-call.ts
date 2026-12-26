// Задача из обращения внешней системы (звонок, записанный её диспетчером). Правила — в README модуля.
import type { PoolClient } from 'pg';
import { newDangers, saidDangers } from '../../hazard/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { clearMismatch } from '../repo/attention.ts';
import { setPhone } from '../repo/source-text.ts';
import * as repo from '../repo/tasks.ts';
import { callPlaceChanged, placeForNew } from './call-place.ts';
import { callTextChanged, continuedText } from './call-text.ts';
import { insertPlanned, notOurs, resolveService } from './insert.ts';
import { isOver, lastContinuation } from './report-danger.ts';
import { dueAt, titleWithHint } from './rules.ts';

export type CallState = 'open' | 'transferred' | 'dispatcher_closed' | 'finished' | 'cancelled';

export interface CallTaskInput {
  /** Ключ источника: подключение и ключ записи, например `accounting:12345`. */
  sourceId: string;
  receivedAt: string;
  workTypeId: string | null;
  /** Служба из словаря служб внешней системы, если код известен. */
  serviceId: string | null;
  /** Дом другой организации или неясно чей (foreign_house, house_unclear), спорный исполнитель (work_conflict) либо наш без участка (no_area) — задача у диспетчера. */
  houseAttention?: string;
  topicLabel: string;
  /** Уточнение по ручной теме оператора («Течь трубы отопления») — к заголовку; текст оператора не меняется. */
  hint?: string | null;
  text: string | null;
  address: repo.TaskAddress;
  applicantPhone: string | null;
  externalDueAt: string | null;
  state: CallState;
  /** Запись старше подключения: загружена история, а не поступило обращение. */
  history?: boolean;
  /** По адресу во время звонка действовало отключение названного ресурса: на проверку диспетчеру. */
  outage?: { id: string; overdue: boolean } | null;
}

export type CallOutcome = { taskId: string; result: 'created' | 'updated' | 'unchanged' };

const DAY_MIN = 24 * 60;

/**
 * Задача создаётся всегда. Сразу закрытой — только если диспетчер закрыл запись сам и в настройках стоит
 * галочка «учитывать отметку». finished и cancelled задачу не закрывают — только показ рядом.
 * Обращения с видом работ-оповещением сюда не приходят: из них делаются оповещения по дому (модуль notices).
 */
async function closesAtOnce(db: PoolClient, state: CallState): Promise<boolean> {
  return state === 'dispatcher_closed' && (await getOrgSettings(db)).honorDispatcherClosed;
}

/** Чужой или спорный дом важнее всего; затем проверка связи с отключением; затем неизвестная тема (участок решится вместе с ней), затем дом без участка. */
function attentionFor(c: CallTaskInput, wt: WorkType | null, toDefault: boolean, outage: CallTaskInput['outage']): string | undefined {
  if (notOurs(c.houseAttention)) return c.houseAttention;
  if (outage) return outage.overdue ? 'outage_overdue' : 'outage_check';
  if (!wt) return 'unknown_topic';
  return c.houseAttention ?? (!c.serviceId && toDefault ? 'no_area' : undefined);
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
  const service = await resolveService(db, c.serviceId ?? wt?.serviceId);
  const received = new Date(c.receivedAt);
  const outage = closed ? null : c.outage;
  return insertPlanned(db, orgId, actorId, {
    workTypeId: wt?.id ?? null, service, title: titleWithHint(wt?.title ?? c.topicLabel, c.hint), description: c.text, address: c.address,
    applicantPhone: c.applicantPhone, source: { kind: 'call', externalId: c.sourceId },
    dueAt: wt ? dueAt(received, wt.dueMinutes) : (c.externalDueAt ?? dueAt(received, DAY_MIN)), receivedAt: c.receivedAt,
    externalDueAt: c.externalDueAt, externalState: c.state, originalTopic: c.topicLabel, history: c.history, finalStatus: closed ? 'closed' : undefined,
    outage: outage ? { id: outage.id, link: 'check' } : null,
    attention: attentionFor(c, wt, service.isDefault, outage),
  });
}

/** Заявка закрыта, а в запись дописали опасность или другой дом: новая заявка со ссылкой на прежнюю. */
async function continueCall(db: PoolClient, orgId: string, actorId: string, c: CallTaskInput, closed: repo.Task): Promise<string> {
  const again = { ...c, sourceId: `${c.sourceId}#${closed.number}-${Date.now()}`, receivedAt: new Date().toISOString(), externalDueAt: null, workTypeId: null, hint: null, outage: null, history: false };
  const address = await placeForNew(db, closed, c.address);
  return createFromCall(db, orgId, actorId, { ...again, text: continuedText(closed.number, c.text?.trim() || c.topicLabel), address }, null, false);
}

/**
 * Слова записи. Вид работ у заявки от новой темы не меняется, но тему могли сменить на опасную («Запах газа»), не тронув текст:
 * тогда она читается вместе с текстом.
 */
function wordsOf(task: repo.Task, c: CallTaskInput): string | null {
  const dangerous = c.topicLabel !== task.originalTopic && newDangers([task.originalTopic, task.originalText], c.topicLabel).length > 0;
  return dangerous ? [c.text?.trim(), `Тема: ${c.topicLabel}`].filter(Boolean).join('\n') : c.text;
}

/** Запись прочитали снова: что в ней исправил оператор. Сначала место, потом слова — об опасности зовут уже по новому адресу. */
async function recordChanged(db: PoolClient, orgId: string, actorId: string, task: repo.Task, read: CallTaskInput): Promise<boolean> {
  const c = { ...read, text: wordsOf(task, read) };
  // Работу внешняя система уже закончила или отменила: по закрытой у нас заявке новую не заводим.
  const over = c.state === 'finished' || c.state === 'cancelled';
  const again = over ? null : (closed: repo.Task) => continueCall(db, orgId, actorId, c, closed);
  const dangerous = saidDangers([c.topicLabel, c.text].filter(Boolean).join('. ')).length > 0;
  const moved = await callPlaceChanged(db, { orgId, userId: actorId }, task, { address: c.address, dangerous }, again);
  const said = await callTextChanged(db, { orgId, actorId }, moved ? (await repo.getTask(db, task.id))! : task, c.text, again);
  // Поля самой заявки — последними: иначе заявка была бы занята раньше дома, а правка диспетчера занимает их наоборот.
  const called = await setPhone(db, task.id, c.applicantPhone);
  const shown = await repo.setExternal(db, task.id, { externalDueAt: c.externalDueAt, externalState: c.state });
  // Прошлую правку этой записи программа могла не принять, а эту приняла.
  const next = isOver(task) ? await lastContinuation(db, task.id) : null;
  const matched = await clearMismatch(db, next?.id ?? task.id);
  return moved || said || called || shown || matched;
}

/**
 * Принять обращение. taskId — задача, уже связанная с этим обращением (повторная присылка):
 * у неё обновляются срок и состояние внешней системы — для показа рядом, а также адрес, телефон и текст, если оператор их исправил.
 * Прочитали ту же запись ещё раз — ничего не меняется и тревога не повторяется.
 * Склейки повторов нет: каждое обращение — своя задача; много обращений по дому дают «возможную аварию».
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
    return { taskId, result: (await recordChanged(db, orgId, actorId, task, c)) ? 'updated' : 'unchanged' };
  }
  const wt = c.workTypeId ? await getWorkType(db, c.workTypeId) : null;
  const closed = await closesAtOnce(db, c.state);
  return { taskId: await createFromCall(db, orgId, actorId, c, wt, closed), result: 'created' };
}
