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

/** Срок задачи по виду работ. */
export function dueAt(createdAt: Date, dueMinutes: number): string {
  return new Date(createdAt.getTime() + dueMinutes * 60_000).toISOString();
}
