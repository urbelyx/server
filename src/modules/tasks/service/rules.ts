// Правила задачи без базы: доставка исполнителю и разрешённые переходы.
import { conflict } from '../../../http/errors.ts';

export type TaskStatus = 'new' | 'assigned' | 'in_progress' | 'done' | 'closed' | 'cancelled';
export type DeliveryMode = 'on_duty' | 'via_master' | 'manual';

export interface Delivery {
  status: TaskStatus;
  assigneeId: string | null;
  needsAttention: boolean;
  attentionReason: string | null;
}

/**
 * Как новая задача доходит до исполнителя — по настройке службы.
 * on_duty: сразу первому дежурному; нет дежурного — в очередь службы с пометкой «нужен человек».
 * via_master и manual: в очередь службы, исполнителя назначает человек.
 */
export function decideDelivery(mode: DeliveryMode, onDuty: string[]): Delivery {
  const queue: Delivery = { status: 'new', assigneeId: null, needsAttention: false, attentionReason: null };
  if (mode !== 'on_duty') return queue;
  const first = onDuty[0];
  if (!first) return { ...queue, needsAttention: true, attentionReason: 'no_one_on_duty' };
  return { ...queue, status: 'assigned', assigneeId: first };
}

export type Action = 'assign' | 'start' | 'complete' | 'confirm' | 'cancel';

const FROM: Record<Action, TaskStatus[]> = {
  assign: ['new', 'assigned', 'in_progress'],
  start: ['assigned'],
  complete: ['assigned', 'in_progress'],
  confirm: ['done'],
  cancel: ['new', 'assigned', 'in_progress'],
};

const TO: Record<Action, TaskStatus> = {
  assign: 'assigned',
  start: 'in_progress',
  complete: 'done',
  confirm: 'closed',
  cancel: 'cancelled',
};

/** Новый статус после действия или отказ, если из текущего статуса так нельзя. */
export function nextStatus(action: Action, current: TaskStatus): TaskStatus {
  if (!FROM[action].includes(current)) throw conflict(`Из статуса ${current} действие ${action} невозможно`);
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

/**
 * Уровень подъёма открытой задачи: 0 — нет, 1 — мастер (не взяли в работу вовремя),
 * 2 — начальник службы (срок прошёл), 3 — директор (просрочка больше настройки службы).
 * «Возможная авария» — не ниже 2.
 */
export function escalationLevel(
  t: { status: TaskStatus; createdAt: string; dueAt: string; emergency?: boolean },
  cfg: EscalationSettings,
  now: Date,
): number {
  if (!['new', 'assigned', 'in_progress'].includes(t.status)) return 0;
  return Math.max(byTime(t, cfg, now), t.emergency ? 2 : 0);
}

/** Уровень только по времени: не взяли вовремя, срок прошёл, просрочка большая. */
function byTime(t: { status: TaskStatus; createdAt: string; dueAt: string }, cfg: EscalationSettings, now: Date): number {
  const overdueMs = now.getTime() - Date.parse(t.dueAt);
  if (overdueMs > 0) {
    return cfg.directorAfterMinutes !== null && overdueMs > cfg.directorAfterMinutes * MINUTE ? 3 : 2;
  }
  const waitingMs = now.getTime() - Date.parse(t.createdAt);
  const notTaken = t.status !== 'in_progress' && cfg.notTakenMinutes !== null;
  return notTaken && waitingMs > cfg.notTakenMinutes! * MINUTE ? 1 : 0;
}
