import type pg from 'pg';
import { dbNow } from '../../../db/clock.ts';
import { withOrgRetry } from '../../../db/pool.ts';
import type { PushLog, Sender } from '../../push/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { adoptOnce, organizationIds } from '../../tasks/index.ts';
import { lockDue } from '../repo/signals.ts';
import { sweep } from '../repo/sweep.ts';
import { deliver } from './deliver.ts';
import { sendDigest } from './digest.ts';
import { advanceSignal } from './engine.ts';
import { followMoved } from './moved.ts';

const BATCH = 50;
/** Порций за один запуск: остальное — через несколько секунд, первыми всегда аварии. */
const MAX_BATCHES = 20;

/**
 * Одна организация: причины по задачам, ступени, отправка на телефоны, сводка. Время — по часам базы, одно на весь проход:
 * ими записаны сроки, смены и замещения, а часы ядра могут отставать. Прерванное базой повторяется сразу, а не через проход.
 */
export async function runForOrg(pool: pg.Pool, orgId: string, sender: Sender | null, log: PushLog, at?: Date): Promise<number> {
  await adoptOnce(pool, orgId);
  const now = at ?? new Date(await dbNow(pool));
  await withOrgRetry(pool, orgId, async (db) => {
    await sweep(db, now);
    await followMoved(db, { orgId, rules: (await getOrgSettings(db)).signalRules, now });
  });
  const seen: string[] = [];
  for (let i = 0; i < MAX_BATCHES; i++) {
    const done = await withOrgRetry(pool, orgId, async (db) => {
      const due = await lockDue(db, now, BATCH, seen);
      if (!due.length) return [];
      const { signalRules: rules } = await getOrgSettings(db);
      for (const s of due) await advanceSignal(db, s, { orgId, rules, now });
      return due.map((s) => s.id);
    });
    seen.push(...done);
    if (done.length < BATCH) break;
  }
  if (!sender) return 0;
  return (await deliver(pool, orgId, sender, log, now)) + (await sendDigest(pool, orgId, sender, log, now));
}

/**
 * Сигналы всех организаций. Работает и без уведомлений на телефон: в панели и приложении сигнал виден всё равно.
 * Сбой в одной организации не останавливает остальные.
 */
export async function runSignals(pool: pg.Pool, sender: Sender | null, log: PushLog = console, at?: Date): Promise<number> {
  let sent = 0;
  let failure: unknown = null;
  for (const orgId of await organizationIds(pool)) {
    try {
      sent += await runForOrg(pool, orgId, sender, log, at);
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
  return sent;
}
