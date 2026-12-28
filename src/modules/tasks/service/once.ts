import type { PoolClient } from 'pg';
import { conflict } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { findOperation, lockOperation, saveOperation } from '../repo/operation-keys.ts';
import { fingerprint } from './fingerprint.ts';
import { forReplay, forStore } from './replay.ts';

/**
 * Ответ с адресом, текстом или именами, который к повтору мог стать чужим: вместо него запоминается только keep
 * (по умолчанию ничего), а повтор получает то, что человеку видно сейчас.
 */
export interface Again<T> {
  keep?: (result: T) => unknown;
  now: (db: PoolClient, me: Principal, kept: unknown) => Promise<T>;
}

export interface Operation<T> {
  /** Ключ операции из заголовка; нет ключа — просто выполнить. */
  key: string | undefined;
  /** Действие и его предмет, например `complete:<номер задачи>`. */
  name: string;
  /** Тело запроса: повтор обязан прислать то же самое. */
  body: unknown;
  again?: Again<T>;
}

/** Между действием и отпечатком содержимого; в самих названиях действий этого знака нет. */
const MARK = '#';

/**
 * Выполнить действие один раз на ключ операции: повтор с тем же ключом и содержимым возвращает первый ответ
 * (данные жителя — только тому, кто видит заявку сейчас, replay.ts).
 * Ключ от другого сотрудника, для другого действия или с другими данными — отказ.
 * Ответ запоминается в той же транзакции, что и само действие; одновременные повторы идут по очереди.
 */
export async function once<T>(db: PoolClient, me: Principal, op: Operation<T>, fn: () => Promise<T>): Promise<T> {
  if (!op.key) return fn();
  await lockOperation(db, me.orgId, op.key);
  const operation = `${op.name}${MARK}${fingerprint(op.body)}`;
  const prior = await findOperation(db, op.key);
  if (prior) {
    // Запись без отпечатка сделана до его появления: сверить не с чем, повтор принимается как раньше.
    const [name, content] = prior.operation.split(MARK);
    if (prior.personId !== me.userId || name !== op.name) {
      throw conflict('Этот ключ операции уже использован для другого действия', 'idempotency_key_reused');
    }
    if (content && prior.operation !== operation) {
      throw conflict('Первая отправка уже принята, а сейчас пришли другие данные. Обновите карточку и проверьте', 'idempotency_key_reused');
    }
    return op.again ? op.again.now(db, me, prior.response) : ((await forReplay(db, me, prior.response)) as T);
  }
  const result = await fn();
  await saveOperation(db, me.orgId, op.key, { personId: me.userId, operation, response: op.again ? (op.again.keep?.(result) ?? null) : forStore(result) });
  return result;
}
