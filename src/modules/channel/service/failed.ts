// Неотправленные жителям: видят администратор (settings.manage) и те, кто распределяет заявки (tasks.assign, по своим службам).
import type { PoolClient } from 'pg';
import { conflict, forbidden, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { hasPermission, scopeOf, servicesWith, type Principal } from '../../rights/index.ts';
import { failedForUpdate, listFailed, requeue, type FailedRow } from '../repo/failed.ts';

interface Reach { serviceIds: string[] | null; withoutTask: boolean }

/** Чьи сообщения видно: null — никаких (403). */
function reach(me: Principal): Reach | null {
  if (hasPermission(me.roles, 'settings.manage') || scopeOf(me, 'tasks.assign') === 'org') return { serviceIds: null, withoutTask: true };
  if (scopeOf(me, 'tasks.assign') === 'service') return { serviceIds: servicesWith(me, 'tasks.assign'), withoutTask: false };
  return null;
}

/** Ответ бота жителю о его счёте содержит суммы: сотруднику без прав на деньги жителей они не показываются. */
const SUM = /[-−]?\d[\d\s]*(?:[.,]\d+)?\s*(?:₽|руб)/gu;
const seesMoney = (me: Principal) => scopeOf(me, 'debts.view') === 'org' && scopeOf(me, 'receipts.view') === 'org';
// Сначала скрыть, потом укоротить: обрезанная посередине сумма прошла бы мимо.
const words = (me: Principal, text: string) => (seesMoney(me) ? text : text.replace(SUM, 'сумма скрыта')).slice(0, 300);

const view = (me: Principal, r: FailedRow) => ({
  id: r.id, createdAt: r.createdAt, failedAt: r.failedAt, attempts: r.attempts, error: r.error, text: words(me, r.text),
  taskId: r.taskId, taskNumber: r.taskNumber,
});

export async function failedMessages(db: PoolClient, me: Principal, limit: number) {
  const r = reach(me);
  if (!r) throw forbidden();
  return { items: (await listFailed(db, r.serviceIds, r.withoutTask, limit)).map((x) => view(me, x)) };
}

export async function retryMessage(db: PoolClient, me: Principal, id: string): Promise<void> {
  const r = reach(me);
  if (!r) throw forbidden();
  const row = await failedForUpdate(db, id);
  const visible = row && (r.serviceIds === null || (row.serviceId !== null && r.serviceIds.includes(row.serviceId)));
  if (!row || !visible) throw notFound();
  if (row.retried) throw conflict('Это сообщение уже отправлено повторно', 'already_retried');
  await requeue(db, id);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'channel.retry', objectType: 'outbox', objectId: id, details: { taskId: row.taskId } });
}
