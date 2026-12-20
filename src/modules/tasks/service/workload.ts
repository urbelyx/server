import type { PoolClient } from 'pg';
import { badRequest, forbidden } from '../../../http/errors.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { getService, onDutyNow } from '../../services/index.ts';
import { workloadOf } from '../repo/workload.ts';

/** Кому назначить: сотрудники службы, дежурные первыми, затем меньше открытых задач, затем по имени. */
export async function workload(db: PoolClient, me: Principal, serviceId: string) {
  if (!allowsService(me, 'tasks.assign', serviceId)) throw forbidden();
  if (!(await getService(db, serviceId))) throw badRequest('Служба не найдена');
  const duty = new Set(await onDutyNow(db, serviceId));
  const items = (await workloadOf(db, serviceId)).map((r) => ({ ...r, onDuty: duty.has(r.personId) }));
  items.sort((a, b) => Number(b.onDuty) - Number(a.onDuty) || a.open - b.open || a.name.localeCompare(b.name, 'ru'));
  return { items };
}
