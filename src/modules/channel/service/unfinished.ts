// Разговоры, которые остались без продолжения. Раз в минуту: разобрать слова жителей, если бот за ответами не приходит, — в них может быть
// опасность или её адрес; передать диспетчеру сообщение, если на вопрос об опасности не ответили (unanswered.ts); отметить в заявке об опасности, что житель замолчал (решение владельца 24.12.2026, правило 5). Сигнал от этого
// не меняется: он ждёт человека.
import type pg from 'pg';
import { withOrg, withOrgRetry } from '../../../db/pool.ts';
import { messengerId } from '../../auth/index.ts';
import { addLine, organizationIds } from '../../tasks/index.ts';
import { markSilent, silentDialogs } from '../repo/unfinished.ts';
import { SILENT_LINE } from './clarify.ts';
import { oneDialog } from './one-by-one.ts';
import { processNext } from './process.ts';
import { passUnanswered } from './unanswered.ts';

/** Работающий бот приходит за ответами каждые секунды: минута — уже сбой у него. Готовые ответы дождутся его в очереди. */
const LATE_MS = 60_000;
const SILENT_MS = 10 * 60_000;
const AT_ONCE = 50;

async function leftover(pool: pg.Pool, orgId: string, bot: string): Promise<void> {
  for (let i = 0; i < AT_ONCE && (await oneDialog(pool, orgId, (db, found) => processNext(db, orgId, bot, found, LATE_MS))); i += 1);
}

async function silent(pool: pg.Pool, orgId: string): Promise<void> {
  await withOrgRetry(pool, orgId, async (db) => {
    for (const { id, taskId } of await silentDialogs(db, SILENT_MS, AT_ONCE)) {
      await addLine(db, orgId, taskId, SILENT_LINE);
      await markSilent(db, id);
    }
  });
}

/** Сбой в одной организации не останавливает остальные. */
export async function runUnfinished(pool: pg.Pool): Promise<void> {
  let failure: unknown = null;
  for (const orgId of await organizationIds(pool)) {
    try {
      const bot = await withOrg(pool, orgId, messengerId);
      if (bot) {
        await leftover(pool, orgId, bot);
        await passUnanswered(pool, orgId, bot);
      }
      await silent(pool, orgId);
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
}
