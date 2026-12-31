// Разговоры, которые остались без продолжения. Раз в минуту: разобрать слова жителей, если бот за ответами не приходит, — в них может быть
// опасность или её адрес; отметить в заявке об опасности, что житель замолчал (решение владельца 24.12.2026, правило 5). Сигнал от этого
// не меняется: он ждёт человека. Обычную брошенную заявку бот напоминает один раз (решение владельца 25.12.2026, правило 4).
import type pg from 'pg';
import { withOrg, withOrgRetry } from '../../../db/pool.ts';
import { messengerId } from '../../auth/index.ts';
import { addLine, organizationIds } from '../../tasks/index.ts';
import { getOrgSettings, intakeAt } from '../../settings/index.ts';
import { abandonedDrafts, markReminded, markSilent, silentDialogs } from '../repo/unfinished.ts';
import { enqueue } from '../repo/outbox.ts';
import { SILENT_LINE } from './clarify.ts';
import { oneDialog } from './one-by-one.ts';
import { processNext } from './process.ts';
import { reminder } from './replies.ts';

/** Работающий бот приходит за ответами каждые секунды: минута — уже сбой у него. Готовые ответы дождутся его в очереди. */
const LATE_MS = 60_000;
const SILENT_MS = 10 * 60_000;
/** Полчаса — предварительно (правило 4). */
const REMIND_AFTER_MS = 30 * 60_000;
const AT_ONCE = 50;

async function leftover(pool: pg.Pool, orgId: string): Promise<void> {
  const bot = await withOrg(pool, orgId, messengerId);
  if (!bot) return;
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

/** Приём закрыт — напоминание ждёт: заявку всё равно не отправить. */
async function abandoned(pool: pg.Pool, orgId: string): Promise<void> {
  await withOrgRetry(pool, orgId, async (db) => {
    const { botHours } = await getOrgSettings(db);
    if (!intakeAt(botHours, new Date()).open) return;
    for (const d of await abandonedDrafts(db, REMIND_AFTER_MS, botHours.timezone, AT_ONCE)) {
      await enqueue(db, orgId, d.channel, d.chatId, [reminder(d.draft)]);
      await markReminded(db, d.id);
    }
  });
}

/** Сбой в одной организации не останавливает остальные. */
export async function runUnfinished(pool: pg.Pool): Promise<void> {
  let failure: unknown = null;
  for (const orgId of await organizationIds(pool)) {
    try {
      await leftover(pool, orgId);
      await silent(pool, orgId);
      await abandoned(pool, orgId);
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
}
