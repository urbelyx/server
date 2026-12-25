import type pg from 'pg';
import { apart } from '../../../db/apart.ts';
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

/** Время — по часам базы, одно на весь проход: ими записаны сроки, смены и замещения, а часы ядра могут отставать. */
const clock = async (pool: pg.Pool) => new Date(await dbNow(pool));

/**
 * Причины по задачам и ступени. Сигнал, на котором ядро ошиблось, остальных не держит: он повторится через несколько секунд.
 * Прерванное базой повторяется сразу, поэтому пройденные сигналы отмечаются только после удачной транзакции.
 */
async function settle(pool: pg.Pool, orgId: string, now: Date): Promise<void> {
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
      for (const s of due) await apart(db, `сигнал ${s.id}`, () => advanceSignal(db, s, { orgId, rules, now }));
      return due.map((s) => s.id);
    });
    seen.push(...done);
    if (done.length < BATCH) break;
  }
}

/** Отправка на телефоны и сводка. */
const send = async (pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> =>
  (await deliver(pool, orgId, sender, log, now)) + (await sendDigest(pool, orgId, sender, log, now));

/** Одна организация: причины, ступени и, если есть чем, отправка. */
export async function runForOrg(pool: pg.Pool, orgId: string, sender: Sender | null, log: PushLog, at?: Date): Promise<number> {
  await adoptOnce(pool, orgId);
  const now = at ?? (await clock(pool));
  await settle(pool, orgId, now);
  return sender ? send(pool, orgId, sender, log, now) : 0;
}

/** Все организации: сбой в одной не останавливает остальные. */
async function everyOrg(pool: pg.Pool, work: (orgId: string) => Promise<number>): Promise<number> {
  let sent = 0;
  let failure: unknown = null;
  for (const orgId of await organizationIds(pool)) {
    try {
      sent += await work(orgId);
    } catch (err) {
      failure ??= err;
    }
  }
  if (failure) throw failure;
  return sent;
}

/** Сигналы всех организаций. Работает и без уведомлений на телефон: в панели и приложении сигнал виден всё равно. */
export const runSignals = (pool: pg.Pool, sender: Sender | null, log: PushLog = console, at?: Date): Promise<number> =>
  everyOrg(pool, (orgId) => runForOrg(pool, orgId, sender, log, at));

/**
 * Только отправка — своей фоновой проверкой (src/jobs/scheduler.ts). Firebase без интернета молчит по 10 секунд на каждый телефон;
 * в одной проверке с сигналами это на минуты задержало бы новые аварии и в панели, и в приложении.
 */
export const sendSignals = (pool: pg.Pool, sender: Sender, log: PushLog = console): Promise<number> =>
  everyOrg(pool, async (orgId) => send(pool, orgId, sender, log, await clock(pool)));
