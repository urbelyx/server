// Есть ли по адресу подтверждённое действующее отключение ресурса. Нужно боту и приёму звонков.
import type { Queryable } from '../../../db/pool.ts';
import { lockConfirmed, type OutageFull, type Resource } from '../repo/outages.ts';
import { fitOf, type Fit } from './places.ts';

export interface OutageMatch {
  outage: OutageFull;
  fit: Fit;
  /** К моменту обращения заявленный срок уже прошёл. */
  overdue: boolean;
}

/** Запись блокируется до конца транзакции: восстановление не отметят, пока обращение сохраняется. */
export async function matchOutage(
  db: Queryable, q: { resource: Resource; houseId: string; entrance?: string | null; at: string },
): Promise<OutageMatch | null> {
  const at = new Date(q.at);
  const found = (await lockConfirmed(db, q.resource, q.houseId, q.at))
    .map((outage) => ({ outage, fit: fitOf(outage.places, q.houseId, q.entrance ?? null, at), overdue: outage.plannedEndAt !== null && outage.plannedEndAt < at }))
    .filter((m): m is OutageMatch => m.fit !== null);
  // Точное совпадение важнее частичного, непросроченное — просроченного.
  found.sort((a, b) => Number(a.fit === 'part') - Number(b.fit === 'part') || Number(a.overdue) - Number(b.overdue));
  return found[0] ?? null;
}
