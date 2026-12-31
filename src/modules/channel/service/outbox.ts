// Очередь исходящих для бота: длинный опрос. Пока бот ждёт, ядро разбирает диалоги после паузы и пишет о ходе заявок.
import type pg from 'pg';
import { apart } from '../../../db/apart.ts';
import { withOrgRetry } from '../../../db/pool.ts';
import { handOver, longPoll, type Caller } from '../../../http/long-poll.ts';
import { lease, type OutgoingRow } from '../repo/outbox.ts';
import { notifyStatuses } from './notify.ts';
import { oneDialog } from './one-by-one.ts';
import { processNext } from './process.ts';

const TICK_MS = 1000;
const NOTIFY_EVERY_MS = 15_000;
/** Столько диалогов разбирается до выдачи ответов: житель, которого уже разобрали, остальных не ждёт. */
const AT_ONCE = 20;
const lastNotify = new Map<string, number>();

async function step(pool: pg.Pool, orgId: string, actorId: string, limit: number, caller: Caller): Promise<OutgoingRow[]> {
  for (let i = 0; i < AT_ONCE && !caller.stopping() && (await oneDialog(pool, orgId, (db, found) => processNext(db, orgId, actorId, found))); i += 1);
  if (Date.now() - (lastNotify.get(orgId) ?? 0) >= NOTIFY_EVERY_MS) {
    lastNotify.set(orgId, Date.now());
    await withOrgRetry(pool, orgId, (db) => apart(db, 'новости о заявках', () => notifyStatuses(db, orgId)));
  }
  // Выданное ушедшему лежало бы две минуты, и столько же ждал бы ответа житель.
  return withOrgRetry(pool, orgId, async (db) => handOver(caller, await lease(db, limit)));
}

export const pollOutbox = (pool: pg.Pool, orgId: string, actorId: string, waitSec: number, limit: number, caller: Caller): Promise<OutgoingRow[]> =>
  longPoll(caller, waitSec, TICK_MS, () => step(pool, orgId, actorId, limit, caller));
