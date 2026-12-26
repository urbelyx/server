// Срок прошёл или долго неизвестен: отметить, чтобы ответственный уточнил. Само отключение не завершается никогда.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { record } from '../../journal/index.ts';
import { holdersOf } from '../../services/index.ts';
import { openSignal } from '../../signals/index.ts';
import { organizationIds } from '../../tasks/index.ts';
import { addHistory, markOverdue } from '../repo/list.ts';
import type { OutageFull } from '../repo/outages.ts';

/** Кто вправе завершить; никого нет — сигнал сам пойдёт дежурному диспетчеру. */
async function askToCheck(db: PoolClient, orgId: string, o: OutageFull): Promise<void> {
  const personIds = (await holdersOf(db, 'outages.close', o.serviceId)).map((h) => h.personId);
  await openSignal(db, { orgId, kind: 'outage_check', taskId: null, subjectId: o.id, serviceId: o.serviceId, personIds });
}

/** Срок не указан: напомнить уточнить через столько часов от начала. */
const UNKNOWN_HOURS = 4;

export async function runOutageChecks(pool: pg.Pool): Promise<number> {
  let marked = 0;
  for (const orgId of await organizationIds(pool)) {
    marked += await withOrg(pool, orgId, async (db) => {
      const list = await markOverdue(db, UNKNOWN_HOURS);
      for (const o of list) {
        await addHistory(db, orgId, o.id, null, 'overdue', { note: o.plannedEndAt ? null : 'Срок восстановления не указан' });
        await askToCheck(db, orgId, o);
        const details = { serviceId: o.serviceId, known: o.plannedEndAt !== null };
        await record(db, { orgId, actorId: null, action: 'outages.overdue', objectType: 'outage', objectId: o.id, details });
      }
      return list.length;
    });
  }
  return marked;
}
