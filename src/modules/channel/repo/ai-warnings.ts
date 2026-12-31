import type { Queryable } from '../../../db/pool.ts';

/** true — об этом поводе ещё не предупреждали. Замок до конца транзакции: два сервера не предупредят дважды. */
export async function claimWarning(db: Queryable, orgId: string, key: string): Promise<boolean> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('ai-warning:' || $1, 0))`, [orgId]);
  const { rowCount } = await db.query(
    `select 1 from audit.journal where object_type = 'organization' and object_id = $1 and action = 'ai.warned' and details->>'key' = $2 limit 1`, [orgId, key]);
  return !rowCount;
}
