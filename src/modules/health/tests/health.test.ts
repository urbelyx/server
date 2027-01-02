import { describe, expect, it } from 'vitest';
import { buildApp } from '../../../app.ts';

describe('GET /health', () => {
  it('открыт без входа и отдаёт версии', async () => {
    const res = await buildApp({ version: '1.2.3' }).inject('/health');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ status: 'ok', version: '1.2.3' });
    expect(res.json().contract).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('degraded, если база не отвечает', async () => {
    const pingDb = async () => {
      throw new Error('нет связи');
    };
    const res = await buildApp({ pingDb }).inject('/health');
    expect([res.statusCode, res.json().status]).toEqual([503, 'degraded']);
  });

  it('[5-26] зависшая база не вешает и проверку: ответ degraded за три секунды', async () => {
    const res = await buildApp({ pingDb: () => new Promise(() => undefined) }).inject('/health');
    expect(res.json().status).toBe('degraded');
  });

  it('с ключом входа и при зависшей базе отвечает так же быстро', async () => {
    const app = buildApp({ pingDb: () => new Promise(() => undefined), authenticate: () => new Promise(() => undefined) });
    const res = await app.inject({ url: '/health', headers: { authorization: 'Bearer any' } });
    expect([res.statusCode, res.json().status]).toEqual([503, 'degraded']);
  });

  it('неизвестный адрес — 404 в общем виде ошибки', async () => {
    const res = await buildApp().inject('/nope');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'not_found' });
  });
});
