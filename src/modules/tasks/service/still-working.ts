// Запрос вошёл, когда человек ещё работал, а выполнился после его отключения: пока ждали заявку, доступ закрыли.
import type { PoolClient } from 'pg';
import { HttpError } from '../../../http/errors.ts';
import { lockPresence } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';

/**
 * Отключали ли человека с начала этого запроса. Вызывать под блокировкой заявки: строка сотрудника придерживается
 * до конца действия, поэтому отключение либо уже видно, либо случится после него.
 */
export async function leftMeanwhile(db: PoolClient, me: Principal): Promise<boolean> {
  return (await lockPresence(db, me.userId)) === 'off';
}

export async function ensureStillWorking(db: PoolClient, me: Principal): Promise<void> {
  if (await leftMeanwhile(db, me)) throw new HttpError(401, 'unauthorized', 'Доступ закрыт: сотрудник отключён');
}
