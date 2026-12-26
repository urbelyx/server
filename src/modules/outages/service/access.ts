// Кто что может с отключением. Права поимённые (core.delegations), здесь — только зона ответственности.
import type { Queryable } from '../../../db/pool.ts';
import { forbidden } from '../../../http/errors.ts';
import { allowsService, serviceFilter, type Principal } from '../../rights/index.ts';
import { servicesWithHouses } from '../repo/list.ts';

export type Right = 'outages.register' | 'outages.confirm' | 'outages.close';

export interface Zone {
  serviceId: string;
  places: { houseServiceId: string | null }[];
}

/**
 * Участок (служба, за которой закреплены дома) действует, только если все дома отключения его.
 * Служба без своих домов (Аварийная, Электрослужба) — если она ответственная за это отключение.
 */
export function inZone(services: string[] | null, housed: Set<string>, o: Zone): boolean {
  if (services === null) return true;
  if (services.some((s) => !housed.has(s) && s === o.serviceId)) return true;
  const areas = services.filter((s) => housed.has(s));
  return areas.length > 0 && o.places.length > 0 && o.places.every((p) => p.houseServiceId !== null && areas.includes(p.houseServiceId));
}

export type Allowed = (right: Right, o: Zone) => boolean;

export async function rightsOf(db: Queryable, me: Principal): Promise<Allowed> {
  const housed = await servicesWithHouses(db);
  return (right, o) => inZone(serviceFilter(me, right), housed, o);
}

export async function ensureRight(db: Queryable, me: Principal, right: Right, o: Zone): Promise<void> {
  if (!(await rightsOf(db, me))(right, o)) throw forbidden();
  // Проверка по службам нужна журналу: по ней он отмечает действие заместителя (details.deputyIn).
  const mine = serviceFilter(me, right) ?? [];
  const concerned = new Set([o.serviceId, ...o.places.map((p) => p.houseServiceId)]);
  for (const id of mine) if (concerned.has(id)) allowsService(me, right, id);
}

/** Видно всё (null) или отключения своих служб и домов своих участков. */
export const viewScope = (me: Principal): string[] | null => serviceFilter(me, 'outages.view');

export function visible(services: string[] | null, o: Zone): boolean {
  return services === null || services.includes(o.serviceId) || o.places.some((p) => p.houseServiceId !== null && services.includes(p.houseServiceId));
}
