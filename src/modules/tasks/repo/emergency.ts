// «Возможная авария»: много обращений по одному дому за короткое время.
import type { Queryable } from '../../../db/pool.ts';

/** Обращения (задачи) по дому в окне времени вокруг момента, кроме отменённых. */
export async function houseRequests(
  db: Queryable,
  houseId: string,
  from: string,
  to: string,
): Promise<{ id: string; group: string | null }[]> {
  const { rows } = await db.query<{ id: string; group: string | null }>(
    `select id, emergency_group as "group" from core.tasks
     where house_id = $1::uuid and received_at between $2 and $3 and status <> 'cancelled' and not quiet`,
    [houseId, from, to],
  );
  return rows;
}

/** Пометить задачи одной группой; открытые поднять не ниже начальника службы (уровень 2). */
export async function markEmergency(db: Queryable, ids: string[], group: string | null): Promise<string> {
  const { rows } = await db.query<{ group: string }>(
    `with g as (select coalesce($2::uuid, gen_random_uuid()) as id)
     update core.tasks t set emergency_group = g.id,
       escalated_at = case when t.status in ('new', 'assigned', 'in_progress') and t.escalation_level < 2
                           then now() else t.escalated_at end,
       escalation_level = case when t.status in ('new', 'assigned', 'in_progress')
                               then greatest(t.escalation_level, 2) else t.escalation_level end,
       updated_at = now()
     from g where t.id = any($1::uuid[])
     returning g.id as "group"`,
    [ids, group],
  );
  return rows[0]!.group;
}
