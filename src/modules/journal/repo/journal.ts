import type { Queryable } from '../../../db/pool.ts';

export interface JournalEntry {
  orgId: string;
  actorId: string | null;
  action: string;
  objectType: string;
  objectId: string | null;
  details: Record<string, unknown>;
}

/**
 * Только дозапись: менять и удалять записи журнала запрещает сама база. Время — самой записи, а не начала транзакции:
 * иначе несколько шагов одного действия стояли бы в истории в случайном порядке.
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

export interface RecentEntry extends JournalRow {
  objectId: string | null;
}

/** Свежие записи с данными действиями, старые сверху (для разбора событий, например уведомлений). */
export async function recentEntries(db: Queryable, actions: string[], since: string, limit = 500): Promise<RecentEntry[]> {
  const { rows } = await db.query<RecentEntry>(
    `select id, created_at as at, actor_id as "actorId", action, object_id as "objectId", details from audit.journal
     where action = any($1::text[]) and created_at >= $2 order by created_at, id limit $3`,
    [actions, since, limit],
  );
  return rows;
}
