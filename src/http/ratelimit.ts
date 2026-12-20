// Ограничение частоты по адресу (в памяти этого сервера): общий предел на любые запросы и строгий — на вход.
// Окно — одна минута. Адрес берётся из соединения или, если ядро за своим прокси (TRUST_PROXY), из X-Forwarded-For.
import type { FastifyInstance } from 'fastify';

export interface RateLimits {
  /** Запросов в минуту с одного адреса, 0 — без предела. */
  perMinute: number;
  /** Попыток входа в минуту с одного адреса. */
  loginPerMinute: number;
}

const WINDOW_MS = 60_000;
const EXEMPT = new Set(['getHealth']);

export class Window {
  private hits = new Map<string, { count: number; resetAt: number }>();
  private readonly max: number;
  private readonly now: () => number;
  constructor(max: number, now: () => number = () => Date.now()) {
    this.max = max;
    this.now = now;
  }

  /** Сколько секунд ждать, если предел превышен; 0 — можно. */
  take(key: string): number {
    if (this.max <= 0) return 0;
    const t = this.now();
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
    const cur = this.hits.get(key);
    if (!cur || cur.resetAt <= t) {
      this.hits.set(key, { count: 1, resetAt: t + WINDOW_MS });
      return 0;
    }
    cur.count++;
    return cur.count > this.max ? Math.ceil((cur.resetAt - t) / 1000) : 0;
  }
}

const int = (raw: string | undefined, fallback: number) => {
  const n = Number(raw);
  return raw !== undefined && Number.isInteger(n) && n >= 0 ? n : fallback;
};

export function limitsFromEnv(env: NodeJS.ProcessEnv = process.env): RateLimits {
  return { perMinute: int(env.RATE_LIMIT_PER_MINUTE, 1200), loginPerMinute: int(env.RATE_LIMIT_LOGIN_PER_MINUTE, 10) };
}

export function addRateLimit(app: FastifyInstance, limits: RateLimits): void {
  const all = new Window(limits.perMinute);
  const login = new Window(limits.loginPerMinute);
  app.addHook('onRequest', async (request, reply) => {
    const op = request.routeOptions.config.operationId;
    if (op && EXEMPT.has(op)) return;
    const ip = request.ip ?? 'unknown';
    const wait = all.take(ip) || (op === 'login' ? login.take(ip) : 0);
    if (wait === 0) return;
    return reply
      .code(429)
      .header('retry-after', String(wait))
      .send({ code: 'too_many_requests', message: `Слишком много запросов. Повторите через ${wait} с`, requestId: request.id });
  });
}
