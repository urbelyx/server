// Служба задачи из обращения (решение владельца 18.12.2026).
import type { Queryable } from '../../../db/pool.ts';
import { serviceOfHouse } from '../../houses/index.ts';
import { routeFor } from '../repo/mappings.ts';

/**
 * Явная передача с приоритетом (Аварийная, Электрослужба) → служба вида работ с галочкой «важнее участка»
 * → участок дома → обычная передача внешней системы.
 * null — служба вида работ или служба по умолчанию (диспетчер) решаются в модуле tasks.
 */
export async function serviceFor(
  db: Queryable,
  connector: string,
  routedTo: string | null | undefined,
  houseId: string | null,
  workType: { serviceId: string | null; overHouse: boolean } | null = null,
): Promise<string | null> {
  const route = routedTo ? await routeFor(db, connector, routedTo) : null;
  if (route?.priority) return route.serviceId;
  if (workType?.overHouse && workType.serviceId) return workType.serviceId;
  const house = houseId ? await serviceOfHouse(db, houseId) : null;
  return house ?? route?.serviceId ?? null;
}
