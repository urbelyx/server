// График при переводе сотрудника. Подключают при запуске ядра (src/jobs/moving.ts): службы уже ссылаются на людей,
// обратной ссылки быть не должно.
import type { PoolClient } from 'pg';

export interface MovingPort {
  /** Очередь изменений графика этого человека. До блокировки самого сотрудника: новая смена берёт их в том же порядке. */
  lock(db: PoolClient, personId: string): Promise<unknown>;
  /** Смены в службах, из которых он уходит. */
  leave(db: PoolClient, m: { orgId: string; actorId: string; personId: string; left: string[]; removeShifts: boolean }): Promise<unknown>;
}

let port: MovingPort | null = null;
export function connectMoving(p: MovingPort | null): void {
  port = p;
}
export const moving = (): MovingPort | null => port;
