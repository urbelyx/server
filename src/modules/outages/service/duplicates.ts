// Повтор записи: тот же ресурс, то же место, пересекающееся время. Показываем существующую, чтобы её дополнили.
import type { Queryable } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { openAt, type OutageFull, type Resource } from '../repo/outages.ts';
import { intersects, overlap, sameUnit, type Period, type PlaceState, type Unit } from './places.ts';

export class OutageExists extends HttpError {
  readonly existing: OutageFull[];
  constructor(existing: OutageFull[]) {
    super(409, 'outage_exists', 'Такое отключение уже зарегистрировано. Дополните существующую запись');
    this.existing = existing;
  }
}

/**
 * Место, которое уже отметили восстановленным, свободно: ресурс мог пропасть там снова. Это верно с обеих сторон:
 * back — места, восстановленные в самой исправляемой записи, и новое отключение в них ей не мешает.
 */
const conflictsAt = (o: OutageFull, u: Unit, back: Unit[]): boolean =>
  !o.places.some((p) => p.restoredAt && sameUnit(p, u))
  && o.places.some((p) => !p.restoredAt && intersects(p, u) && !back.some((b) => sameUnit(b, p)));

/** Запись, которую исправляют: с самой собой она не спорит. */
interface Own {
  id: string;
  places: PlaceState[];
}

/** Вызывать под lockResource. */
export async function ensureUnique(db: Queryable, resource: Resource, units: Unit[], period: Period, own?: Own): Promise<void> {
  const back = (own?.places ?? []).filter((p) => p.restoredAt);
  const now = new Date();
  const houses = [...new Set(units.map((u) => u.houseId))];
  const found = (await openAt(db, resource, houses)).filter((o) =>
    o.id !== own?.id && overlap(o, period, now)
    && units.some((u) => conflictsAt(o, u, back)));
  if (found.length) throw new OutageExists(found.slice(0, 10));
}
