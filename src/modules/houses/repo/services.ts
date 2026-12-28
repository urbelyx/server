// Распределение домов по участкам (службам): core.houses.service_id.
import type { Queryable } from '../../../db/pool.ts';

export interface HouseService {
  houseId: string;
  serviceId: string;
}

export async function listHouseServices(db: Queryable): Promise<HouseService[]> {
  const { rows } = await db.query<HouseService>(
    `select id as "houseId", service_id as "serviceId" from core.houses where service_id is not null order by id`,
  );
  return rows;
}

/** Заменить распределение целиком. Возвращает, сколько домов из списка нашлось (остальные — чужие или неизвестные). */
export async function replaceHouseServices(db: Queryable, items: HouseService[]): Promise<number> {
  await db.query(`update core.houses set service_id = null, updated_at = now() where service_id is not null`);
  const { rowCount } = await db.query(
    `update core.houses h set service_id = x.service_id, updated_at = now()
     from unnest($1::uuid[], $2::uuid[]) as x(house_id, service_id) where h.id = x.house_id`,
    [items.map((i) => i.houseId), items.map((i) => i.serviceId)],
  );
  return rowCount ?? 0;
}

/** Участок дома, если задан. */
export async function serviceOfHouse(db: Queryable, houseId: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string | null }>(`select coalesce(m.service_id, h.service_id) as id from core.houses h
     left join core.houses m on m.id = h.merged_into where h.id = $1`, [houseId]);
  return rows[0]?.id ?? null;
}

/** Участок ли это: за службой закреплён хотя бы один дом. Аварийная и Электрослужба — нет. */
export async function isAreaService(db: Queryable, serviceId: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.houses where service_id = $1 limit 1`, [serviceId]);
  return (rowCount ?? 0) > 0;
}
