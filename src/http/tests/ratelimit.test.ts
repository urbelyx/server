import { describe, expect, it } from 'vitest';
import { buildApp } from '../../app.ts';
import { limitsFromEnv, Window } from '../ratelimit.ts';

describe('ограничение частоты по адресу', () => {
  it('окно минута: сверх предела — сколько ждать; через минуту снова можно', () => {
    let now = 0;
    const w = new Window(2, () => now);
    expect([w.take('a'), w.take('a'), w.take('b')]).toEqual([0, 0, 0]);
    expect(w.take('a')).toBe(60);
    now = 30_000;
    expect(w.take('a')).toBe(30);
    now = 60_000;
    expect(w.take('a')).toBe(0);
    expect(new Window(0).take('a')).toBe(0);
  });

  it('пределы из окружения; неверные значения — по умолчанию', () => {
    expect(limitsFromEnv({})).toEqual({ perMinute: 1200, loginPerMinute: 10, loginPerAddressMinute: 60, connectorPerMinute: 6000 });
    expect(limitsFromEnv({ RATE_LIMIT_PER_MINUTE: '0', RATE_LIMIT_LOGIN_PER_MINUTE: 'x' })).toEqual({ perMinute: 0, loginPerMinute: 10, loginPerAddressMinute: 60, connectorPerMinute: 6000 });
  });

  it('вход: сверх предела — 429 с Retry-After; проверка здоровья не ограничена', async () => {
    const app = buildApp({ rateLimits: { perMinute: 5, loginPerMinute: 2, loginPerAddressMinute: 10 }, authenticate: async () => null });
    const login = () => app.inject({ method: 'POST', url: '/auth/login', payload: { login: 'x.y', password: 'p', client: 'web' } });
    await login();
    await login();
    const third = await login();
    expect(third.statusCode).toBe(429);
    expect(third.headers['retry-after']).toBe('60');
    expect(third.json().code).toBe('too_many_requests');
    for (let i = 0; i < 6; i++) await app.inject('/health');
    expect((await app.inject('/health')).statusCode).toBe(200);
    // общий предел 5: три попытки входа + два запроса, шестой — 429
    expect((await app.inject('/me')).statusCode).toBe(401);
    expect((await app.inject('/me')).statusCode).toBe(401);
    expect((await app.inject('/me')).statusCode).toBe(429);
    await app.close();
  });

});

describe('ограничение частоты: вход и прокси', () => {
  it('вход: предел на логин с адреса, другой логин с того же адреса входит; по адресу — общий мягкий предел', async () => {
    const app = buildApp({ rateLimits: { perMinute: 100, loginPerMinute: 2, loginPerAddressMinute: 5 }, authenticate: async () => null });
    const login = (name: string) => app.inject({ method: 'POST', url: '/auth/login', payload: { login: name, password: 'p', client: 'web' } });
    await login('a.a');
    await login('A.a ');
    expect((await login('a.a')).statusCode).toBe(429);
    expect((await login('b.b')).statusCode).not.toBe(429);
    await login('c.c');
    expect((await login('d.d')).statusCode).toBe(429);
    await app.close();
  });

  it('за своим прокси адрес берётся из X-Forwarded-For', async () => {
    const app = buildApp({ rateLimits: { perMinute: 1, loginPerMinute: 1 }, trustProxy: '127.0.0.1', authenticate: async () => null });
    const from = (ip: string) => app.inject({ method: 'GET', url: '/me', headers: { 'x-forwarded-for': ip } });
    expect((await from('203.0.113.1')).statusCode).toBe(401);
    expect((await from('203.0.113.2')).statusCode).toBe(401);
    expect((await from('203.0.113.1')).statusCode).toBe(429);
    await app.close();
  });
});

describe('ограничение частоты: программы-подключения', () => {
  const bot = { userId: 'b', orgId: 'o', name: 'Бот', roles: ['messenger'], memberships: [], sessionId: null, mustChangePassword: false };
  const setup = () => {
    const live = new Set(['agt_bot']);
    const app = buildApp({
      rateLimits: { perMinute: 3, loginPerMinute: 2, connectorPerMinute: 5 },
      authenticate: async (r) => (live.has(r.headers.authorization?.slice(7) ?? '') ? bot : null),
    });
    const ask = async (key?: string) => (await app.inject({ url: '/me', headers: key ? { authorization: `Bearer ${key}` } : {} })).statusCode;
    return { app, ask, live };
  };
  const times = async (n: number, ask: () => Promise<number>) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(await ask());
    return out;
  };

  it('у проверенного ключа свой счёт: поток бота не мешает людям с того же адреса, но и ему есть предел', async () => {
    const { app, ask } = setup();
    // Первый запрос считается по адресу (ключ ещё не проверен), следующие пять — по ключу.
    const codes = await times(7, () => ask('agt_bot'));
    expect(codes.map((c) => c === 429)).toEqual([false, false, false, false, false, false, true]);
    expect(await times(3, () => ask())).toEqual([401, 401, 429]);
    await app.close();
  });

  it('выдуманные ключи своего счёта не получают, отозванный его теряет', async () => {
    const { app, ask, live } = setup();
    await ask('agt_bot');
    live.delete('agt_bot');
    expect(await ask('agt_bot')).toBe(401);
    expect([await ask('agt_x1'), await ask('agt_x2'), await ask('agt_x3')]).toEqual([401, 401, 429]);
    expect(await ask('agt_bot')).toBe(429);
    await app.close();
  });
});
