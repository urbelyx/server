// Фоновая раздача заявок: раз в несколько секунд по всем организациям (src/jobs/scheduler.ts).
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { apart } from '../../../db/apart.ts';
import { withOrg } from '../../../db/pool.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { enterOfferGate, lockDue, lockOpen, tryLockDispatch, urgentOpen } from '../repo/dispatch.ts';
import { organizationIds } from '../repo/escalation.ts';
import { openOffers, withoutReplacement } from '../repo/offers.ts';
import { afterAnswer, closeDispatch, dropUnfit, over, Round, step, switchOff } from './dispatch.ts';
import { whyUnfit } from './dispatch-rules.ts';

const BATCH = 200;
/** Ошибка на одной заявке раздачу остальных не останавливает: к этой ядро вернётся в следующий раз. */
const alone = (db: PoolClient, taskId: string, work: () => Promise<unknown>) => apart(db, `подбор по заявке ${taskId}`, work);

/** Предложения, которые человек больше не может принять: сначала найти без блокировок, потом перепроверить под ними. */
async function sweepUnfit(round: Round): Promise<void> {
  const taskIds = new Set<string>();
  for (const o of await openOffers(round.db)) {
    const worker = (await round.workersIn(o.serviceId)).find((w) => w.id === o.personId);
    if (whyUnfit(await round.work(o.workTypeId), worker, round.now)) taskIds.add(o.taskId);
  }
  for (const id of taskIds) {
    await alone(round.db, id, async () => {
      const d = await lockOpen(round.db, id);
      if (d) await dropUnfit(round, d);
    });
  }
}

/** Предложение отозвали вместе с отключением сотрудника — предложить следующему, не дожидаясь таймера. */
async function replaceWithdrawn(round: Round): Promise<void> {
  for (const id of await withoutReplacement(round.db)) {
    await alone(round.db, id, async () => {
      const d = await lockOpen(round.db, id);
      if (d?.onDuty && !over(d)) await afterAnswer(round, d);
    });
  }
}

async function runForOrg(db: PoolClient, orgId: string, now: Date): Promise<number> {
  if (!(await tryLockDispatch(db, orgId))) return 0;
  await enterOfferGate(db, orgId);
  const on = (await getOrgSettings(db)).taskOffers;
  const round = new Round(db, orgId, now);
  for (const id of await urgentOpen(db)) {
    await alone(db, id, async () => { if (await lockOpen(db, id)) await closeDispatch(db, orgId, null, id, 'emergency'); });
  }
  if (on) {
    await sweepUnfit(round);
    await replaceWithdrawn(round);
  }
  const due = await lockDue(db, now, BATCH, !on);
  // По очереди и в порядке срочности: загрузка каждого меняется с каждым предложением.
  for (const d of due) await alone(db, d.taskId, () => ((on && d.onDuty) || over(d) ? step(round, d) : switchOff(round, d)));
  return due.length;
}

/** Раздача одной организации. */
export const runDispatchFor = (pool: pg.Pool, orgId: string, now = new Date()): Promise<number> => withOrg(pool, orgId, (db) => runForOrg(db, orgId, now));

/** Разобрать заявки, к которым пора вернуться. Безопасно запускать с нескольких серверов сразу. */
export async function runDispatch(pool: pg.Pool, now = new Date()): Promise<number> {
  let done = 0;
  for (const orgId of await organizationIds(pool)) done += await runDispatchFor(pool, orgId, now);
  return done;
}
