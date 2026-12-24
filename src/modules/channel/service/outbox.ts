// Очередь исходящих для бота: длинный опрос. Пока бот ждёт, ядро разбирает диалоги после паузы и пишет о ходе заявок.
import type pg from 'pg';
import { withOrg, withOrgRetry } from '../../../db/pool.ts';
import { postponeDialog } from '../repo/dialogs.ts';
import { lease, type OutgoingRow } from '../repo/outbox.ts';
import { notifyStatuses } from './notify.ts';
import { processNext } from './process.ts';

const TICK_MS = 1000;
const NOTIFY_EVERY_MS = 15_000;
/** Столько диалогов разбирается до выдачи ответов: житель, которого уже разобрали, остальных не ждёт. */
const AT_ONCE = 20;
const AGAIN_MS = 60_000;
const lastNotify = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Разобрать один диалог своей транзакцией. Сбой в нём не лишает ответов остальных жителей: к нему вернёмся через минуту,
 * слова жителя никуда не денутся. false — разбирать больше нечего.
 */
async function talkNext(pool: pg.Pool, orgId: string, actorId: string): Promise<boolean> {
  const at: { dialogId?: string } = {};
  try {
    return await withOrgRetry(pool, orgId, (db) => processNext(db, orgId, actorId, (id) => { at.dialogId = id; }));
  } catch (err) {
    const { dialogId } = at;
    if (!dialogId) throw err;
    process.stderr.write(`Диалог ${dialogId}: разбор не удался (${(err as { code?: string }).code ?? (err as Error).name}), повтор через минуту\n`);
    await withOrg(pool, orgId, (db) => postponeDialog(db, dialogId, AGAIN_MS));
    return true;
  }
}

async function step(pool: pg.Pool, orgId: string, actorId: string, limit: number): Promise<OutgoingRow[]> {
  for (let i = 0; i < AT_ONCE && (await talkNext(pool, orgId, actorId)); i += 1);
  const newsTime = Date.now() - (lastNotify.get(orgId) ?? 0) >= NOTIFY_EVERY_MS;
  if (newsTime) lastNotify.set(orgId, Date.now());
  return withOrgRetry(pool, orgId, async (db) => {
    if (newsTime) await notifyStatuses(db, orgId);
    return lease(db, limit);
  });
}

export async function pollOutbox(pool: pg.Pool, orgId: string, actorId: string, waitSec: number, limit: number): Promise<OutgoingRow[]> {
  const until = Date.now() + waitSec * 1000;
  for (;;) {
    const items = await step(pool, orgId, actorId, limit);
    if (items.length > 0 || Date.now() + TICK_MS > until) return items;
    await sleep(TICK_MS);
  }
}
