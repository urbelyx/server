import type { FastifyInstance } from 'fastify';
import { loadContract } from '../../../contract/index.ts';

export interface HealthOptions {
  version: string;
  /** Проверка базы. Нет базы — нет проверки. */
  pingDb?: () => Promise<void>;
}

export async function healthRoutes(app: FastifyInstance, opts: HealthOptions): Promise<void> {
  app.get('/health', { config: { operationId: 'getHealth' } }, async () => {
    let status: 'ok' | 'degraded' = 'ok';
    if (opts.pingDb) {
      try {
        await opts.pingDb();
      } catch {
        status = 'degraded';
      }
    }
    return { status, version: opts.version, contract: loadContract().contract };
  });
}
