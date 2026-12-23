// Записи о передаче в журнал и закрытие просьбы вместе с задачей.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { lockOpen, setAnswer } from '../repo/handovers.ts';

export type Who = Pick<Principal, 'orgId'> & { userId: string | null };

/** Запись в журнал: только номера, причины остаются в самой передаче. */
export async function note(db: PoolClient, who: Who, h: { id: string; fromServiceId: string; toServiceId: string }, taskId: string, step: string, extra = {}) {
  const details = { handoverId: h.id, fromServiceId: h.fromServiceId, serviceId: h.toServiceId, ...extra };
  await record(db, { orgId: who.orgId, actorId: who.userId, action: `tasks.handover_${step}`, objectType: 'task', objectId: taskId, details });
}

/** Задача выполнена, закрыта, отменена или сменила службу иначе: отвечать больше не на что. */
export async function closeOpen(db: PoolClient, who: Who, taskId: string): Promise<void> {
  const h = await lockOpen(db, taskId);
  if (!h) return;
  await setAnswer(db, h.id, 'closed', { by: who.userId });
  await note(db, who, h, taskId, 'closed');
}
