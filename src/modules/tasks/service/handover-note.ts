// Записи о передаче в журнал, её сигналы и закрытие просьбы вместе с задачей.
import type { PoolClient } from 'pg';
import { record, type JournalStep } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { closeSignals, openSignal } from '../../signals/index.ts';
import { lockOpen, setAnswer, type HandoverState } from '../repo/handovers.ts';

export type Who = Pick<Principal, 'orgId'> & { userId: string | null };

/** Запись в журнал: только номера, причины остаются в самой передаче. */
export async function note(db: PoolClient, who: Who, h: { id: string; fromServiceId: string; toServiceId: string }, taskId: string, step: JournalStep<'tasks.handover_'>, extra = {}) {
  const details = { handoverId: h.id, fromServiceId: h.fromServiceId, serviceId: h.toServiceId, ...extra };
  await record(db, { orgId: who.orgId, actorId: who.userId, action: `tasks.handover_${step}`, objectType: 'task', objectId: taskId, details });
}

/**
 * Сигнал по состоянию передачи: ждут ответа — начальнику и заместителю принимающей службы, спор — диспетчеру.
 * Решено, отозвано, закрыто — сигнала нет. Порядок, повторы и ночное время ведёт modules/signals.
 */
export async function signal(db: PoolClient, orgId: string, h: { id: string; fromServiceId: string; toServiceId: string }, taskId: string, state: HandoverState) {
  if (state !== 'waiting') await closeSignals(db, { kind: 'transfer_request', subjectId: h.id, reason: state });
  if (state !== 'dispute') await closeSignals(db, { kind: 'transfer_dispute', subjectId: h.id, reason: state });
  const common = { orgId, taskId, subjectId: h.id };
  if (state === 'waiting') await openSignal(db, { ...common, kind: 'transfer_request', serviceId: h.toServiceId });
  if (state === 'dispute') await openSignal(db, { ...common, kind: 'transfer_dispute', serviceId: h.fromServiceId });
}

/** Задача выполнена, закрыта, отменена или сменила службу иначе: отвечать больше не на что. */
export async function closeOpen(db: PoolClient, who: Who, taskId: string): Promise<void> {
  const h = await lockOpen(db, taskId);
  if (!h) return;
  await setAnswer(db, h.id, 'closed', { by: who.userId });
  await signal(db, who.orgId, h, taskId, 'closed');
  await note(db, who, h, taskId, 'closed');
}
