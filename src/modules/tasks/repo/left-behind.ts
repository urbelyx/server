import type { Queryable } from '../../../db/pool.ts';
import type { HazardKind } from '../../hazard/index.ts';
import { DANGERS } from './dangers.ts';

/**
 * Отменённые заявки дома houseId, об опасности которых там больше никто не знает: отменить их дали только потому, что о том же
 * говорила открытая заявка movedId, а она теперь о другом доме. По каждой опасности — последняя отменённая.
 */
export async function leftBehind(db: Queryable, movedId: string, houseId: string): Promise<{ id: string; kinds: HazardKind[] }[]> {
  const { rows } = await db.query<{ id: string; kinds: HazardKind[] }>(
    `select last.id, array_agg(last.kind) as kinds from (
       select distinct on (d.kind) y.id, d.kind
       from core.tasks m cross join lateral ${DANGERS('m')} gone
         join core.tasks y on y.house_id = $2 and y.status = 'cancelled' and not y.quiet and y.closed_at > m.created_at
         cross join lateral ${DANGERS('y')} d
       where m.id = $1 and d.kind = gone.kind and d.kind <> 'requests' and not exists (
         select 1 from core.tasks z cross join lateral ${DANGERS('z')} o
         where z.house_id = $2 and z.id <> m.id and not z.quiet and z.status not in ('closed', 'cancelled') and o.kind = d.kind)
       order by d.kind, y.closed_at desc, y.id) last
     group by last.id order by last.id`, [movedId, houseId]);
  return rows;
}
