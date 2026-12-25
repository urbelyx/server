// Передачи между службами для просмотра и фоновая проверка сроков ответа.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { notFound } from '../../../http/errors.ts';
import { serviceFilter, type Principal } from '../../rights/index.ts';
import { listServices } from '../../services/index.ts';
import { organizationIds } from '../repo/escalation.ts';
import * as repo from '../repo/handovers.ts';
import { canHandOver, handoverServices, settlesHandovers } from './access.ts';
import { checkDue } from './handover.ts';

/** Телефон в тексте обращения: до принятия принимающей службе он не нужен. */
export const hidePhones = (text: string | null): string | null =>
  text === null ? null : text.replace(/\+?\d(?:[\s().-]*\d){9,}/g, '[телефон скрыт]');

function view(me: Principal, h: repo.Handover) {
  const waiting = h.state === 'waiting';
  return {
    ...h,
    taskId: undefined,
    canAnswer: waiting && canHandOver(me, h.toServiceId),
    canWithdraw: waiting && canHandOver(me, h.fromServiceId),
    canSettle: (waiting || h.state === 'dispute') && settlesHandovers(me),
    task: { ...h.task, description: hidePhones(h.task.description) },
  };
}

export async function one(db: PoolClient, me: Principal, id: string) {
  const h = await repo.getHandover(db, id);
  if (!h) throw notFound();
  return view(me, h);
}

export async function list(db: PoolClient, me: Principal, q: { open?: boolean; taskId?: string; limit?: number; cursor?: string }) {
  const seen = serviceFilter(me, 'tasks.view');
  const page = await repo.listHandovers(db, { serviceIds: seen, open: q.open ?? true, taskId: q.taskId, limit: q.limit ?? 50, cursor: q.cursor });
  return { items: page.items.map((h) => view(me, h)), nextCursor: page.nextCursor, counts: await repo.countHandovers(db, handoverServices(me), seen) };
}

/** Кому можно передать: все службы, кроме диспетчерской. Начальник видит здесь только названия чужих служб. */
export async function targets(db: PoolClient) {
  const all = await listServices(db, null);
  return { items: all.filter((s) => !s.isDefault).map((s) => ({ id: s.id, title: s.title })) };
}

/** Сроки ответа по всем организациям. Безопасно запускать с нескольких серверов сразу. */
export async function runHandovers(pool: pg.Pool, now = new Date()): Promise<number> {
  let n = 0;
  for (const orgId of await organizationIds(pool)) n += await withOrg(pool, orgId, (db) => checkDue(db, orgId, now));
  return n;
}
