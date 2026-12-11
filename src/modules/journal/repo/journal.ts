import type { Queryable } from '../../../db/pool.ts';

export interface JournalEntry {
  orgId: string;
  actorId: string | null;
  action: string;
  objectType: string;
  objectId: string | null;
  details: Record<string, unknown>;
}

/** Только дозапись: менять и удалять записи журнала запрещает сама база. */
export async function insertEntry(db: Queryable, e: JournalEntry): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into audit.journal (org_id, actor_id, action, object_type, object_id, details)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [e.orgId, e.actorId, e.action, e.objectType, e.objectId, e.details],
  );
  return rows[0]!.id;
}
