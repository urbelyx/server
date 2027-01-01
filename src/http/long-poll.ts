// Длинный опрос: программа (бот, помощник) спрашивает, есть ли работа, а ядро держит запрос, пока она не появится или не выйдет время.
// Ушедшему работа не выдаётся, а остановка ядра ожидание прерывает: иначе ядро ждало бы конца опроса, пока его не убьют посреди начатого.
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from './context.ts';

export interface Caller {
  /** Соединение закрыто: ответ уже никто не прочитает. */
  gone: () => boolean;
  /** Ядро останавливается: ответить тем, что есть. Программа спросит снова, когда ядро запустится. */
  stopping: () => boolean;
}

const waiting = new WeakSet<FastifyRequest>();
/** Запрос был долгим опросом. */
export const waitedForWork = (req: FastifyRequest): boolean => waiting.has(req);

export function callerOf(ctx: ModuleContext, req: FastifyRequest): Caller {
  waiting.add(req);
  return { gone: () => req.raw.socket.destroyed, stopping: () => ctx.stopping?.aborted ?? false };
}

/** Пока выбирали работу, спросивший ушёл. */
class Left extends Error {}

/** Последнее действие выдачи, внутри её транзакции: ушедшему выданное возвращается в очередь, а не лежит, пока не выйдет срок. */
export function handOver<T>(caller: Caller, items: T[]): T[] {
  if (caller.gone()) throw new Left();
  return items;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function longPoll<T>(caller: Caller, waitSec: number, tickMs: number, look: () => Promise<T[]>): Promise<T[]> {
  const until = Date.now() + waitSec * 1000;
  while (!caller.gone() && !caller.stopping()) {
    const items = await look().catch((err: unknown) => {
      if (err instanceof Left) return [];
      throw err;
    });
    if (items.length > 0 || Date.now() + tickMs > until) return items;
    await sleep(tickMs);
  }
  return [];
}
