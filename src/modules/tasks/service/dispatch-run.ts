// Фоновая раздача заявок: раз в несколько секунд по всем организациям (src/jobs/scheduler.ts).
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { lockDue, tryLockDispatch } from '../repo/dispatch.ts';
import { organizationIds } from '../repo/escalation.ts';
import { Round, step, switchOff } from './dispatch.ts';

const BATCH = 200;

async function runForOrg(db: PoolClient, orgId: string, now: Date): Promise<number> {
  const on = (await getOrgSettings(db)).taskOffers;
  if (!(await tryLockDispatch(db, orgId))) return 0;
  const due = await lockDue(db, now, BATCH, !on);
  const round = new Round(db, orgId, now);
  // По очереди и в порядке срочности: загрузка каждого меняется с каждым предложением.
  for (const d of due) await (on && d.onDuty ? step(round, d) : switchOff(round, d));
  return due.length;
}

/** Разобрать заявки, к которым пора вернуться. Безопасно запускать с нескольких серверов сразу. */
export async function runDispatch(pool: pg.Pool, now = new Date()): Promise<number> {
  let done = 0;
  for (const orgId of await organizationIds(pool)) done += await withOrg(pool, orgId, (db) => runForOrg(db, orgId, now));
  return done;
}
