import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { findOperation, saveOperation } from '../repo/operation-keys.ts';

/**
 * Выполнить действие один раз на ключ операции: повтор с тем же ключом возвращает первый ответ.
 * Ключ от другого сотрудника или для другого действия — отказ. Без ключа — просто выполнить.
 * Ответ запоминается в той же транзакции, что и само действие.
 */
export async function once<T>(
  db: PoolClient,
  me: Principal,
  key: string | undefined,
  operation: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (!key) return fn();
  const prior = await findOperation(db, key);
  if (prior) {
    if (prior.personId !== me.userId || prior.operation !== operation) {
      throw conflict('Этот ключ операции уже использован для другого действия', 'idempotency_key_reused');
    }
    return prior.response as T;
  }
  const result = await fn();
  await saveOperation(db, me.orgId, key, { personId: me.userId, operation, response: result });
  return result;
}
