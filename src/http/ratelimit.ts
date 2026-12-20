// Ограничение частоты по адресу (в памяти этого сервера): общий предел на любые запросы и строгий — на вход.
// Вход — по паре «адрес + логин» и мягче по адресу. Окно — одна минута. Адрес берётся из соединения или, если ядро за своим прокси (TRUST_PROXY), из X-Forwarded-For.
import type { FastifyInstance, FastifyReply } from 'fastify';

export interface RateLimits {
  /** Запросов в минуту с одного адреса, 0 — без предела. */
  perMinute: number;
  /** Попыток входа в минуту с одного адреса на один логин. */
  loginPerMinute: number;
  /** Попыток входа в минуту с одного адреса на все логины (офис за одним адресом). */
  loginPerAddressMinute?: number;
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
  return {
    perMinute: int(env.RATE_LIMIT_PER_MINUTE, 1200),
    loginPerMinute: int(env.RATE_LIMIT_LOGIN_PER_MINUTE, 10),
    loginPerAddressMinute: int(env.RATE_LIMIT_LOGIN_PER_ADDRESS_MINUTE, 60),
  };
}

const tooMany = (reply: FastifyReply, requestId: string, wait: number) =>
  reply
    .code(429)
    .header('retry-after', String(wait))
    .send({ code: 'too_many_requests', message: `Слишком много запросов. Повторите через ${wait} с`, requestId });

/**
 * Общий предел — до разбора тела. Вход — после разбора: по паре «адрес + логин» (перебор паролей одного человека)
 * и отдельно, мягче, по адресу (перебор логинов). Офис за одним адресом не делит 10 попыток на всех.
 */
export function addRateLimit(app: FastifyInstance, limits: RateLimits): void {
  const all = new Window(limits.perMinute);
  const login = new Window(limits.loginPerMinute);
  const loginAddress = new Window(limits.loginPerAddressMinute ?? limits.loginPerMinute * 6);
  app.addHook('onRequest', async (request, reply) => {
    const op = request.routeOptions.config.operationId;
    if (op && EXEMPT.has(op)) return;
    const wait = all.take(request.ip ?? 'unknown');
    if (wait > 0) return tooMany(reply, request.id, wait);
  });
  app.addHook('preValidation', async (request, reply) => {
    const op = request.routeOptions.config.operationId;
    if (op !== 'login' && op !== 'loginByCode' && op !== 'startMessengerLogin') return;
    const ip = request.ip ?? 'unknown';
    const body = request.body as { login?: unknown } | undefined;
    const name = op === 'login' && typeof body?.login === 'string' ? body.login.trim().toLowerCase() : `${op}`;
    const wait = loginAddress.take(ip) || login.take(`${ip}\n${name}`);
    if (wait > 0) return tooMany(reply, request.id, wait);
  });
}
