// «Возможная авария»: много обращений по одному дому за короткое время.
import type { Queryable } from '../../../db/pool.ts';

export interface HouseRequest {
  id: string;
  group: string | null;
  reports: number;
  open: boolean;
}

/** Обращение людей, а не работа, которую организация выдала сама (отключение и подключение электроэнергии). */
const IS_REQUEST = `not exists (select 1 from core.task_field_work f where f.task_id = core.tasks.id)`;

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
): Promise<HouseRequest[]> {
  const { rows } = await db.query<HouseRequest>(
    `select id, emergency_group as "group", reports, status in ('new', 'assigned', 'in_progress') as open from core.tasks
     where house_id = $1::uuid and received_at between $2 and $3 and status <> 'cancelled' and not quiet and ${IS_REQUEST}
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

/** Сколько в группе обращений (задача из домового чата — сразу несколько), которые считаются для «возможной аварии» (не тихие, не отменённые). */
export async function groupSize(db: Queryable, group: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select coalesce(sum(reports), 0)::int as n from core.tasks where emergency_group = $1 and not quiet and status <> 'cancelled'`, [group]);
  return rows[0]!.n;
}

/** Снять группу со всех её задач. Уровень подъёма пересчитает фоновая проверка. */
export async function dissolveGroup(db: Queryable, group: string): Promise<void> {
  await db.query(`update core.tasks set emergency_group = null, updated_at = now() where emergency_group = $1`, [group]);
}

/** Жителей стало больше: поднять число обращений открытой задачи (никогда не уменьшается). null — менять нечего. */
export async function raiseReports(
  db: Queryable, taskId: string, reports: number,
): Promise<{ houseId: string; receivedAt: string; group: string | null } | null> {
  const { rows } = await db.query<{ houseId: string; receivedAt: string; group: string | null }>(
    `update core.tasks set reports = $2, updated_at = now()
     where id = $1 and reports < $2 and status in ('new', 'assigned', 'in_progress') and house_id is not null
     returning house_id as "houseId", received_at as "receivedAt", emergency_group as "group"`,
    [taskId, reports]);
  return rows[0] ?? null;
}
