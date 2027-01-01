import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../../app.ts';
import { callerOf, waitedForWork } from '../long-poll.ts';
import { diskOf, Traffic, within } from '../traffic.ts';

const lost = (code: string) => Object.assign(new Error('connect 10.0.0.5:5432'), { code });
const answerTo = async (err: Error, method: 'GET' | 'POST' = 'GET') => {
  const app = buildApp({ authenticate: async () => { throw err; } });
  const res = await app.inject({ method, url: method === 'GET' ? '/me' : '/tasks', payload: method === 'POST' ? {} : undefined });
  await app.close();
  return res;
};

afterEach(() => vi.restoreAllMocks());

describe('отчёт о запросах', () => {
  it('95 и 99 из 100 — время, в которое уложилось столько запросов', () => {
    const times = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect([within(times, 95), within(times, 99), within([7], 95), within([], 95)]).toEqual([95, 99, 7, 0]);
  });

  it('люди и программы отдельно; долгий опрос считается, но в скорость не входит; после отчёта счёт с нуля', () => {
    const t = new Traffic();
    for (let i = 1; i <= 100; i++) t.add('people', i === 1 ? 503 : 200, i);
    t.add('programs', 200, null);
    t.add('people', 429, 1);
    expect(t.report(5, { usedPercent: 63, freeGb: 41 })).toBe(
      'Запросы за 5 мин: люди 101, ошибок 1, 95 из 100 за 95 мс, 99 из 100 за 99 мс; программы 1, ошибок 0; отказов по частоте 1; диск занят на 63 %, свободно 41 ГБ');
    expect(t.report(5, { usedPercent: 90, freeGb: 3 })).toBe('Запросы за 5 мин: люди 0, ошибок 0; программы 0, ошибок 0; диск занят на 90 %, свободно 3 ГБ. ВНИМАНИЕ: место кончается');
    expect(t.report(5, null)).toContain('диск: нет данных');
  });

  it('отдельных строк не больше тридцати за отчёт, об остальных сказано числом', () => {
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const t = new Traffic();
    for (let i = 0; i < 35; i++) t.line('строка');
    expect(written).toHaveBeenCalledTimes(30);
    expect(t.report(5, null)).toContain('строк не показано 5');
  });

  it('диск читается; нет такой папки — данных нет, а не ноль', async () => {
    const disk = await diskOf('/');
    expect(disk!.usedPercent).toBeGreaterThan(0);
    expect(disk!.usedPercent).toBeLessThanOrEqual(100);
    expect(await diskOf('/нет/такой/папки')).toBeNull();
  });

  it('запрос ядро считает само, проверку здоровья — нет; долгий опрос помечен', async () => {
    const traffic = new Traffic();
    const app = buildApp({ traffic, authenticate: async () => null });
    await app.inject('/health');
    await app.inject('/me');
    await app.close();
    expect(traffic.report(5, null)).toMatch(/^Запросы за 5 мин: люди 1, ошибок 0, 95/);
    const request = { raw: { socket: { destroyed: false } } } as never;
    expect(waitedForWork(request)).toBe(false);
    callerOf({ pool: null }, request);
    expect(waitedForWork(request)).toBe(true);
  });
});

describe('номер запроса', () => {
  it('свой у каждого, виден в заголовке и в ошибке; присланный программой сохраняется, мусор — нет', async () => {
    const app = buildApp({ authenticate: async () => null });
    const ask = (id?: string) => app.inject({ url: '/me', headers: id ? { 'x-request-id': id } : {} });
    const a = await ask();
    const b = await ask();
    expect(a.json().requestId).toBe(a.headers['x-request-id']);
    expect(a.json().requestId).not.toBe(b.json().requestId);
    expect((await ask('bot-12345678')).json().requestId).toBe('bot-12345678');
    for (const bad of ['+79990001122 Иванов', 'x', 'a'.repeat(65), 'abcdefgh\tijk']) expect((await ask(encodeURI(bad))).json().requestId).toMatch(/^[0-9a-f-]{36}$/);
    await app.close();
  });
});

describe('база не отвечает', () => {
  it('503 и «повторите», а не «ошибка сервера»; причина — в журнале, без адреса базы', async () => {
    const written = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const res = await answerTo(lost('ECONNREFUSED'));
    expect([res.statusCode, res.headers['retry-after']]).toEqual([503, '5']);
    expect(res.json()).toMatchObject({ code: 'busy', message: 'Сервер занят. Повторите через минуту' });
    const line = String(written.mock.calls[0]?.[0]);
    expect(line).toContain(`GET /me (${res.json().requestId})`);
    expect(line).not.toContain('10.0.0.5');
  });

  it('все подключения заняты — действие не начиналось; связь оборвалась посреди изменения — просим проверить', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    expect((await answerTo(new Error('timeout exceeded when trying to connect'), 'POST')).json().message).toBe('Сервер занят. Повторите через минуту');
    const cut = (await answerTo(new Error('Connection terminated unexpectedly'), 'POST')).json();
    expect(cut).toMatchObject({ code: 'busy', message: expect.stringContaining('Проверьте, сохранилось ли') });
    expect((await answerTo(new Error('Connection terminated unexpectedly'))).json().message).toBe('Сервер занят. Повторите через минуту');
  });
});
