import type { PoolClient } from 'pg';
import { badRequest, forbidden } from '../../../http/errors.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { absentNow, getService, onDutyNow, reasonSeenFor } from '../../services/index.ts';
import { workloadOf } from '../repo/workload.ts';
import { performersOf } from './performers.ts';

/** Кому назначить: исполнители службы, дежурные первыми, затем меньше открытых задач, затем по имени. */
export async function workload(db: PoolClient, me: Principal, serviceId: string) {
  if (!allowsService(me, 'tasks.assign', serviceId)) throw forbidden();
  if (!(await getService(db, serviceId))) throw badRequest('Служба не найдена');
  const duty = new Set(await onDutyNow(db, serviceId));
  const performers = await performersOf(db, serviceId);
  const rows = (await workloadOf(db, serviceId)).filter((r) => performers.has(r.personId));
  const absent = await absentNow(db, rows.map((r) => r.personId));
  const seen = await reasonSeenFor(db, me, rows.map((r) => r.personId));
  const items = rows.map((r) => {
    const kind = absent.get(r.personId);
    const offline = kind === 'offline';
    return { ...r, absentUntil: r.absentUntil ? new Date(r.absentUntil).toISOString() : null, onDuty: duty.has(r.personId), absent: kind !== undefined, offline, ...(kind && !offline && seen(r.personId) ? { absenceKind: kind } : {}) };
  });
  items.sort((a, b) => Number(a.absent) - Number(b.absent) || Number(b.onDuty) - Number(a.onDuty) || a.open - b.open || a.name.localeCompare(b.name, 'ru'));
  return { items };
}
