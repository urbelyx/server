// Что сделать вместе с отключением сотрудника. Подключают при запуске ядра (src/jobs/leaving.ts): задачи и люди
// не ссылаются друг на друга по кругу.
import type { PoolClient } from 'pg';

export interface LeavingPort {
  /** До блокировки сотрудника: фоновая раздача берёт свои замки в таком же порядке. */
  lock(db: PoolClient, orgId: string): Promise<unknown>;
  /** Отозвать всё, на что он ещё не ответил. */
  withdraw(db: PoolClient, w: { orgId: string; actorId: string; personId: string }): Promise<unknown>;
}

let port: LeavingPort | null = null;
export function connectLeaving(p: LeavingPort | null): void {
  port = p;
}
export const leaving = (): LeavingPort | null => port;
