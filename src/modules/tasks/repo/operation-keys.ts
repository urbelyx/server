import type { Queryable } from '../../../db/pool.ts';

export interface StoredOperation {
  personId: string;
  /** Действие, предмет и отпечаток содержимого: `complete:<номер>#<sha256>`. */
  operation: string;
  response: unknown;
}

/** Очередь одинаковых ключей до конца транзакции: второй запрос дождётся ответа первого, а не выполнится рядом. */
export async function lockOperation(db: Queryable, orgId: string, key: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('operation:' || $1 || ':' || $2, 0))`, [orgId, key]);
}

export async function findOperation(db: Queryable, key: string): Promise<StoredOperation | null> {
  const { rows } = await db.query<StoredOperation>(
    `select person_id as "personId", operation, response from core.operation_keys where key = $1`,
    [key],
  );
  return rows[0] ?? null;
}

/**
 * Запомнить ответ операции; ключи старше 30 дней убираются тут же (своя организация). Столько же живёт вход в приложение:
 * телефон без связи не должен вернуться позже, чем ядро забудет его повтор.
 */
export async function saveOperation(db: Queryable, orgId: string, key: string, op: StoredOperation): Promise<void> {
  await db.query(`delete from core.operation_keys where created_at < now() - interval '30 days'`);
  await db.query(
    `insert into core.operation_keys (org_id, key, person_id, operation, response) values ($1, $2, $3, $4, $5)`,
    [orgId, key, op.personId, op.operation, JSON.stringify(op.response)],
  );
}
