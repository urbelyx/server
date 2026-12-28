// Правила задачи без базы: доставка исполнителю и разрешённые переходы.
import { conflict } from '../../../http/errors.ts';

export type TaskStatus = 'new' | 'assigned' | 'in_progress' | 'done' | 'closed' | 'cancelled';
export type DeliveryMode = 'on_duty' | 'via_master' | 'manual';

export interface Delivery {
  status: TaskStatus;
  assigneeId: string | null;
  needsAttention: boolean;
  attentionReason: string | null;
  /** Заявку раздаст подбор (service/dispatch.ts): предложит исполнителям на смене. */
  dispatch: boolean;
}

/**
 * Как новая задача доходит до исполнителя — по настройке службы.
 * on_duty: с галочкой организации taskOffers (offers) — подбор предложит дежурным; без неё — сразу первому дежурному; нет дежурного — в очередь службы с пометкой «нужен человек».
 * via_master и manual: в очередь службы, исполнителя назначает человек.
 */
export function decideDelivery(mode: DeliveryMode, onDuty: string[], offers = false): Delivery {
  const queue: Delivery = { status: 'new', assigneeId: null, needsAttention: false, attentionReason: null, dispatch: false };
  if (mode !== 'on_duty') return queue;
  if (offers) return { ...queue, dispatch: true };
  const first = onDuty[0];
  if (!first) return { ...queue, needsAttention: true, attentionReason: 'no_one_on_duty' };
  return { ...queue, status: 'assigned', assigneeId: first };
}

export type Action = 'assign' | 'take' | 'start' | 'complete' | 'confirm' | 'return' | 'resolve' | 'cancel';

const FROM: Record<Action, TaskStatus[]> = {
  assign: ['new', 'assigned', 'in_progress'],
  take: ['new'],
  start: ['assigned'],
  complete: ['assigned', 'in_progress'],
  confirm: ['done'],
  return: ['done'],
  resolve: ['new', 'assigned'],
  cancel: ['new', 'assigned', 'in_progress'],
};

const TO: Record<Action, TaskStatus> = {
  assign: 'assigned',
  take: 'assigned',
  start: 'in_progress',
  complete: 'done',
  confirm: 'closed',
  return: 'assigned',
  resolve: 'closed',
  cancel: 'cancelled',
};

const STATUS_RU: Record<TaskStatus, string> = {
  new: 'новая', assigned: 'назначена', in_progress: 'в работе', done: 'выполнена', closed: 'закрыта', cancelled: 'отменена',
};
const ACTION_RU: Record<Action, string> = {
  assign: 'назначить', take: 'взять себе', start: 'начать работу', complete: 'отметить выполнение',
  confirm: 'подтвердить', return: 'вернуть на доработку', resolve: 'закрыть без выезда', cancel: 'отменить',
};

/** Статус словами для текста отказа. */
export const statusRu = (s: TaskStatus) => STATUS_RU[s];

/** Новый статус после действия или отказ (код bad_status), если из текущего статуса так нельзя. */
export function nextStatus(action: Action, current: TaskStatus): TaskStatus {
  if (!FROM[action].includes(current)) {
    throw conflict(`Задача ${STATUS_RU[current]} — ${ACTION_RU[action]} нельзя`, 'bad_status');
  }
  return TO[action];
}

/** Заголовок с уточнением темы: «Отопление: течь трубы отопления». Уточнение, совпадающее с названием, не повторяется. */
export function titleWithHint(title: string, hint?: string | null): string {
  if (!hint || hint.toLocaleLowerCase('ru-RU') === title.toLocaleLowerCase('ru-RU')) return title;
  return `${title}: ${hint}`.slice(0, 500);
}

/** Срок задачи по виду работ. */
export function dueAt(createdAt: Date, dueMinutes: number): string {
  return new Date(createdAt.getTime() + dueMinutes * 60_000).toISOString();
}

export interface EscalationSettings {
  notTakenMinutes: number | null;
  directorAfterMinutes: number | null;
}

const MINUTE = 60_000;

interface Waiting { status: TaskStatus; waitingSince: string | Date; dueAt: string }

/**
 * Уровень подъёма открытой задачи: 0 — нет, 1 — мастер (не взяли в работу вовремя),
 * 2 — начальник службы (срок прошёл), 3 — директор (просрочка больше настройки службы).
 * «Возможная авария» — не ниже 2. waitingSince — с какого времени задача ждёт нынешних людей.
 */
export function escalationLevel(
  t: Waiting & { emergency?: boolean },
  cfg: EscalationSettings,
  now: Date,
): number {
  if (!['new', 'assigned', 'in_progress'].includes(t.status)) return 0;
  return Math.max(byTime(t, cfg, now), t.emergency ? 2 : 0);
}

/** Уровень только по времени: не взяли вовремя, срок прошёл, просрочка большая. */
function byTime(t: Waiting, cfg: EscalationSettings, now: Date): number {
  const overdueMs = now.getTime() - new Date(t.dueAt).getTime();
  if (overdueMs > 0) {
    return cfg.directorAfterMinutes !== null && overdueMs > cfg.directorAfterMinutes * MINUTE ? 3 : 2;
  }
  const waitingMs = now.getTime() - new Date(t.waitingSince).getTime();
  const notTaken = t.status !== 'in_progress' && cfg.notTakenMinutes !== null;
  return notTaken && waitingMs > cfg.notTakenMinutes! * MINUTE ? 1 : 0;
}
