import type { Queryable } from '../../../db/pool.ts';

export interface StoredOperation {
  personId: string;
  operation: string;
  response: unknown;
}

export async function findOperation(db: Queryable, key: string): Promise<StoredOperation | null> {
  const { rows } = await db.query<StoredOperation>(
    `select person_id as "personId", operation, response from core.operation_keys where key = $1`,
    [key],
  );
  return rows[0] ?? null;
}

/** Запомнить ответ операции; ключи старше 7 дней убираются тут же (своя организация). */
export async function saveOperation(db: Queryable, orgId: string, key: string, op: StoredOperation): Promise<void> {
  await db.query(`delete from core.operation_keys where created_at < now() - interval '7 days'`);
  await db.query(
    `insert into core.operation_keys (org_id, key, person_id, operation, response) values ($1, $2, $3, $4, $5)`,
    [orgId, key, op.personId, op.operation, JSON.stringify(op.response)],
  );
}
