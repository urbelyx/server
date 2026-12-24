// Очередь исходящих для бота: длинный опрос. Пока бот ждёт, ядро разбирает диалоги после паузы и пишет о ходе заявок.
import type pg from 'pg';
import { apart } from '../../../db/apart.ts';
import { withOrg } from '../../../db/pool.ts';
import { lease, type OutgoingRow } from '../repo/outbox.ts';
import { notifyStatuses } from './notify.ts';
import { processDue } from './process.ts';

const TICK_MS = 1000;
const NOTIFY_EVERY_MS = 15_000;
const lastNotify = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Бот перезапустился и ответа уже не ждёт. */
class Left extends Error {}

async function step(pool: pg.Pool, orgId: string, actorId: string, limit: number, gone: () => boolean): Promise<OutgoingRow[]> {
  await withOrg(pool, orgId, async (db) => {
    await processDue(db, orgId, actorId);
    if (Date.now() - (lastNotify.get(orgId) ?? 0) >= NOTIFY_EVERY_MS) {
      lastNotify.set(orgId, Date.now());
      await apart(db, 'новости о заявках', () => notifyStatuses(db, orgId));
    }
  });
  return withOrg(pool, orgId, async (db) => {
    const items = await lease(db, limit);
    if (gone()) throw new Left();
    return items;
  });
}

/** gone — ушёл ли бот. Выданное ушедшему лежало бы две минуты, и столько же ждал бы ответа житель. */
export async function pollOutbox(
  pool: pg.Pool, orgId: string, actorId: string, waitSec: number, limit: number, gone: () => boolean = () => false,
): Promise<OutgoingRow[]> {
  const until = Date.now() + waitSec * 1000;
  while (!gone()) {
    const items = await step(pool, orgId, actorId, limit, gone).catch((err: unknown) => {
      if (err instanceof Left) return [];
      throw err;
    });
    if (items.length > 0 || Date.now() + TICK_MS > until) return items;
    await sleep(TICK_MS);
  }
  return [];
}
