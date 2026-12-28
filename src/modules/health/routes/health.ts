import type { FastifyInstance } from 'fastify';
import { loadContract } from '../../../contract/index.ts';

export interface HealthOptions {
  version: string;
  /** Проверка базы. Нет базы — нет проверки. */
  pingDb?: () => Promise<void>;
}

/** Зависшая база не отвечает и не отказывает: дольше этого не ждём, иначе спросивший решил бы, что молчит само ядро. */
const PING_MS = 3000;

function inTime(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout;
  const late = new Promise<void>((_, reject) => { timer = setTimeout(() => reject(new Error('база не отвечает')), PING_MS); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function healthRoutes(app: FastifyInstance, opts: HealthOptions): Promise<void> {
  app.get('/health', { config: { operationId: 'getHealth' } }, async () => {
    let status: 'ok' | 'degraded' = 'ok';
    if (opts.pingDb) {
      try {
        await inTime(opts.pingDb());
      } catch {
        status = 'degraded';
      }
    }
    return { status, version: opts.version, contract: loadContract().contract };
  });
}
