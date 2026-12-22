// Перенос задач на другой дом при склейке домов (модуль houses). Меняется только address.houseId.
import type { Queryable } from '../../../db/pool.ts';

/** Все задачи дома переходят к главному дому; возвращает их номера (для отката). */
export async function moveTasksHouse(db: Queryable, fromId: string, intoId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `update core.tasks set address = jsonb_set(address, '{houseId}', to_jsonb($2::text)) where house_id = $1 returning id`,
    [fromId, intoId],
  );
  return rows.map((r) => r.id);
}

/** Откат: задачи из списка, которые всё ещё на главном доме, возвращаются прежнему дому. */
export async function restoreTasksHouse(db: Queryable, ids: string[], fromId: string, intoId: string): Promise<number> {
  const { rowCount } = await db.query(
    `update core.tasks set address = jsonb_set(address, '{houseId}', to_jsonb($2::text)) where id = any($1::uuid[]) and house_id = $3`,
    [ids, fromId, intoId],
  );
  return rowCount ?? 0;
}
