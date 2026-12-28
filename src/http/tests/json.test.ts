import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { addJsonParser } from '../json.ts';

async function sent(payload: string) {
  const app = Fastify();
  addJsonParser(app);
  app.post('/', async (request) => ({ body: request.body }));
  const res = await app.inject({ method: 'POST', url: '/', payload, headers: { 'content-type': 'application/json' } });
  return { status: res.statusCode, body: res.json().body as unknown };
}

describe('разбор тела запроса', () => {
  it('нулевой символ убирается из строк, где бы ни стоял', async () => {
    expect(await sent(JSON.stringify({ a: 'Пахнет\u0000 газом', b: ['\u0000', { c: '\\\u0000\u0000x' }] }))).toEqual({ status: 200, body: { a: 'Пахнет газом', b: ['', { c: '\\x' }] } });
  });
  it('«\\u0000» словами остаётся как написано', async () => {
    const text = { a: '\\u0000', b: 'C:\\u0000', c: '\\\\u0000' };
    expect(await sent(JSON.stringify(text))).toEqual({ status: 200, body: text });
  });
  it('обычный разбор прежний: пустое тело, испорченный JSON и подмена прототипа — отказ', async () => {
    for (const bad of ['', '{', '{"__proto__": {"a": 1}}']) expect((await sent(bad)).status).toBe(400);
  });
});
