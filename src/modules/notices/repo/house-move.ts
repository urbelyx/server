// Перенос оповещений на другой дом при склейке домов (модуль houses).
import type { Queryable } from '../../../db/pool.ts';

export async function moveNoticesHouse(db: Queryable, fromId: string, intoId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `update core.house_notices set house_id = $2 where house_id = $1 returning id`,
    [fromId, intoId],
  );
  return rows.map((r) => r.id);
}

export async function restoreNoticesHouse(db: Queryable, ids: string[], fromId: string, intoId: string): Promise<number> {
  const { rowCount } = await db.query(
    `update core.house_notices set house_id = $2 where id = any($1::uuid[]) and house_id = $3`,
    [ids, fromId, intoId],
  );
  return rowCount ?? 0;
}
