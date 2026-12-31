import type { Queryable } from '../../../db/pool.ts';
import type { JournalAction } from '../service/actions.ts';

export interface JournalEntry {
  orgId: string;
  actorId: string | null;
  action: JournalAction;
  objectType: string;
  objectId: string | null;
  details: Record<string, unknown>;
}

/**
 * Только дозапись: менять и удалять записи журнала запрещает сама база. Время — самой записи, а не начала транзакции:
 * кто ждал блокировку, записывается после того, кого ждал, а шаги одного действия стоят в истории по порядку.
 */
export async function insertEntry(db: Queryable, e: JournalEntry): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into audit.journal (org_id, actor_id, action, object_type, object_id, details, created_at)
     values ($1, $2, $3, $4, $5, $6, clock_timestamp()) returning id`,
    [e.orgId, e.actorId, e.action, e.objectType, e.objectId, e.details],
  );
  return rows[0]!.id;
}

export interface JournalRow {
  id: string;
  at: string;
  actorId: string | null;
  action: string;
  details: Record<string, unknown>;
}

/** Записи по одной записи (например, задаче), старые сверху. */
export async function entriesFor(db: Queryable, objectType: string, objectId: string, limit = 500): Promise<JournalRow[]> {
  const { rows } = await db.query<JournalRow>(
    `select id, created_at as at, actor_id as "actorId", action, details from audit.journal
     where object_type = $1 and object_id = $2 order by created_at, id limit $3`,
    [objectType, objectId, limit],
  );
  return rows;
}

/** Кто последним сделал это действие с объектом. */
export async function lastActorOf(db: Queryable, objectType: string, objectId: string, action: string): Promise<string | null> {
  const { rows } = await db.query<{ actorId: string | null }>(
    `select actor_id as "actorId" from audit.journal
     where object_type = $1 and object_id = $2 and action = $3 order by created_at desc, id desc limit 1`,
    [objectType, objectId, action],
  );
  return rows[0]?.actorId ?? null;
}

export interface RecentEntry extends JournalRow {
  objectId: string | null;
}

/** Свежие записи с данными действиями, старые сверху (для разбора событий, например уведомлений). skip — уже разобранные. */
export async function recentEntries(
  db: Queryable, actions: string[], since: string, limit = 500, skip: string[] = [],
): Promise<RecentEntry[]> {
  const { rows } = await db.query<RecentEntry>(
    `select id, created_at as at, actor_id as "actorId", action, object_id as "objectId", details from audit.journal
     where action = any($1::text[]) and created_at >= $2 and not (id = any($4::uuid[])) order by created_at, id limit $3`,
    [actions, since, limit, skip],
  );
  return rows;
}

/**
 * Когда над записью последний раз сделали одно из действий. Действие withKey считается, только если
 * в его сведениях есть это поле (например, правка, сменившая службу).
 */
export async function lastActionAt(
  db: Queryable, objectType: string, ids: string[], actions: string[], withKey: { action: string; key: string },
): Promise<Map<string, Date>> {
  if (ids.length === 0) return new Map();
  const { rows } = await db.query<{ id: string; at: Date }>(
    `select object_id as id, max(created_at) as at from audit.journal
     where object_type = $1 and object_id = any($2::text[]) and (action = any($3::text[]) or (action = $4 and details ? $5))
     group by object_id`,
    [objectType, ids, actions, withKey.action, withKey.key],
  );
  return new Map(rows.map((r) => [r.id, r.at]));
}
