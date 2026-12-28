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

export interface Where {
  houseId: string;
  entrance?: string | null;
  at: string;
}

/** Все подходящие, лучшие первыми. */
export async function matches(db: Queryable, resource: Resource, q: Where, lock: boolean): Promise<OutageMatch[]> {
  const at = new Date(q.at);
  const found = (await lockConfirmed(db, resource, q.houseId, q.at, lock))
    .map((outage) => ({ outage, fit: fitOf(outage.places, q.houseId, q.entrance ?? null, at), overdue: outage.plannedEndAt !== null && outage.plannedEndAt < at }))
    .filter((m): m is OutageMatch => m.fit !== null);
  // Точное совпадение важнее частичного, непросроченное — просроченного.
  return found.sort((a, b) => Number(a.fit === 'part') - Number(b.fit === 'part') || Number(a.overdue) - Number(b.overdue));
}

/** Запись блокируется до конца транзакции: восстановление не отметят, пока обращение сохраняется. */
export async function matchOutage(db: Queryable, q: Where & { resource: Resource }): Promise<OutageMatch | null> {
  return (await matches(db, q.resource, q, true))[0] ?? null;
}
