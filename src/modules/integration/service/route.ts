// Служба задачи из обращения (решения владельца 18.12 и 23.12.2026).
import type { Queryable } from '../../../db/pool.ts';
import { HOUSE_ATTENTION, houseStanding, type HouseAttention } from '../../houses/index.ts';
import { routeFor } from '../repo/mappings.ts';
import { getDefaultService } from '../../services/index.ts';

export interface CallRoute {
  /** null — служба вида работ или служба по умолчанию (диспетчер) решаются в модуле tasks. */
  serviceId: string | null;
  /** Дом другой организации или неясно чей — задача у диспетчера с этой причиной. */
  attention?: HouseAttention;
}

/**
 * Явная передача с приоритетом (Аварийная, Электрослужба) → служба вида работ с галочкой «важнее участка»
 * → дом не свой: диспетчер, даже если внешняя система указала участок
 * → участок дома → обычная передача внешней системы.
 */
export async function serviceFor(
  db: Queryable,
  connector: string,
  routedTo: string | null | undefined,
  houseId: string | null,
  workType: { serviceId: string | null; overHouse: boolean } | null = null,
): Promise<CallRoute> {
  const route = routedTo ? await routeFor(db, connector, routedTo) : null;
  if (route?.priority) return { serviceId: route.serviceId };
  if (workType?.overHouse && workType.serviceId) return { serviceId: workType.serviceId };
  const house = await houseStanding(db, houseId);
  const attention = HOUSE_ATTENTION[house.kind];
  if (attention) return { serviceId: (await getDefaultService(db))?.id ?? null, attention };
  return { serviceId: house.serviceId ?? route?.serviceId ?? null };
}
