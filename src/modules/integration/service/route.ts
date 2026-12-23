// Служба задачи из обращения (решения владельца 18.12 и 23.12.2026).
import type { Queryable } from '../../../db/pool.ts';
import { placeOfHouse, type HouseAttention } from '../../houses/index.ts';
import { routeFor } from '../repo/mappings.ts';
import { getDefaultService } from '../../services/index.ts';

export interface CallRoute {
  /** null — служба вида работ или служба по умолчанию (диспетчер) решаются в модуле tasks. */
  serviceId: string | null;
  /** Дом другой организации, неясно чей либо наш без участка — задача у диспетчера с этой причиной. */
  attention?: HouseAttention;
}

/**
 * Явная передача с приоритетом (Аварийная, Электрослужба) → служба вида работ с галочкой «важнее участка»
 * → дом с противоречивыми записями: диспетчер; чужой дом: договорённость «работаем мы», при включённом запрете — диспетчер
 * → участок дома → наш дом без участка: диспетчер → обычная передача внешней системы.
 */
export async function serviceFor(
  db: Queryable,
  connector: string,
  routedTo: string | null | undefined,
  houseId: string | null,
  workType: { id: string; serviceId: string | null; overHouse: boolean } | null = null,
): Promise<CallRoute> {
  const route = routedTo ? await routeFor(db, connector, routedTo) : null;
  if (route?.priority) return { serviceId: route.serviceId };
  if (workType?.overHouse && workType.serviceId) return { serviceId: workType.serviceId };
  const place = await placeOfHouse(db, houseId, workType?.id ?? null);
  if (place.attention) return { serviceId: (await getDefaultService(db))?.id ?? null, attention: place.attention };
  return { serviceId: place.serviceId ?? route?.serviceId ?? null };
}
