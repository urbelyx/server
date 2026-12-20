// «Возможная авария»: много обращений по одному дому за короткое время.
import type { Queryable } from '../../../db/pool.ts';

/**
 * Обращения (задачи) по дому в окне времени вокруг момента, кроме отменённых и тихих — под блокировкой строк.
 * Блокировка нужна, чтобы считать по свежему состоянию: если переразбор в другой транзакции как раз делает
 * эти задачи тихими, запрос дождётся его и перепроверит условие. Порядок блокировки — как у переразбора.
 */
export async function houseRequests(
  db: Queryable,
  houseId: string,
  from: string,
  to: string,
): Promise<{ id: string; group: string | null }[]> {
  const { rows } = await db.query<{ id: string; group: string | null }>(
    `select id, emergency_group as "group" from core.tasks
     where house_id = $1::uuid and received_at between $2 and $3 and status <> 'cancelled' and not quiet
       and source_kind <> 'meter'
     order by received_at, id for update`,
    [houseId, from, to],
  );
  return rows;
}

/**
 * Одна проверка «возможной аварии» на дом за раз: два одновременных новых обращения по дому
 * иначе не видят друг друга (каждое ещё не записано) и оба насчитывают меньше порога.
 */
export async function lockHouse(db: Queryable, houseId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('emergency:' || $1, 0))`, [houseId]);
}

/** Пометить задачи одной группой; открытые поднять не ниже начальника службы (уровень 2). */
export async function markEmergency(db: Queryable, ids: string[], group: string | null): Promise<string | null> {
  const { rows } = await db.query<{ group: string }>(
    `with g as (select coalesce($2::uuid, gen_random_uuid()) as id)
     update core.tasks t set emergency_group = g.id,
       escalated_at = case when t.status in ('new', 'assigned', 'in_progress') and t.escalation_level < 2
                           then now() else t.escalated_at end,
       escalation_level = case when t.status in ('new', 'assigned', 'in_progress')
                               then greatest(t.escalation_level, 2) else t.escalation_level end,
       updated_at = now()
     from g where t.id = any($1::uuid[]) and not t.quiet
     returning g.id as "group"`,
    [ids, group],
  );
  // Задачи могли стать тихими после того, как их отобрали (переразбор в другой транзакции).
  return rows[0]?.group ?? null;
}

/** Сколько в группе задач, которые считаются для «возможной аварии» (не тихие, не отменённые). */
export async function groupSize(db: Queryable, group: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from core.tasks where emergency_group = $1 and not quiet and status <> 'cancelled'`, [group]);
  return rows[0]!.n;
}

/** Снять группу со всех её задач. Уровень подъёма пересчитает фоновая проверка. */
export async function dissolveGroup(db: Queryable, group: string): Promise<void> {
  await db.query(`update core.tasks set emergency_group = null, updated_at = now() where emergency_group = $1`, [group]);
}
