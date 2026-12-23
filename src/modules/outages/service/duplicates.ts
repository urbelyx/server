// Повтор записи: тот же ресурс, то же место, пересекающееся время. Показываем существующую, чтобы её дополнили.
import type { Queryable } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { openAt, type OutageFull, type Resource } from '../repo/outages.ts';
import { intersects, overlap, sameUnit, type Period, type Unit } from './places.ts';

export class OutageExists extends HttpError {
  readonly existing: OutageFull[];
  constructor(existing: OutageFull[]) {
    super(409, 'outage_exists', 'Такое отключение уже зарегистрировано. Дополните существующую запись');
    this.existing = existing;
  }
}

/** Место, которое здесь уже отметили восстановленным, свободно: ресурс мог пропасть там снова. */
const conflictsAt = (o: OutageFull, u: Unit): boolean =>
  !o.places.some((p) => p.restoredAt && sameUnit(p, u)) && o.places.some((p) => !p.restoredAt && intersects(p, u));

/** Вызывать под lockResource. except — сама запись, если её исправляют. */
export async function ensureUnique(db: Queryable, resource: Resource, units: Unit[], period: Period, except?: string): Promise<void> {
  const now = new Date();
  const houses = [...new Set(units.map((u) => u.houseId))];
  const found = (await openAt(db, resource, houses)).filter((o) =>
    o.id !== except && overlap(o, period, now)
    && units.some((u) => conflictsAt(o, u)));
  if (found.length) throw new OutageExists(found.slice(0, 10));
}
