import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { normalizeCode } from '../service/login-code.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const byCode = (code: string) => t.api.raw('POST', '/auth/code', { code, client: 'android' });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест код входа');
  ids.w = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Работник', roles: ['worker'] })).body.id;
  ids.d = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
});
afterAll(async () => t?.close());

describe('код входа: разбор', () => {
  it('цифры, пробелы, дефисы и приставка QR', () => {
    expect(normalizeCode('1234 5678')).toBe('12345678');
    expect(normalizeCode('URBELYX-STAFF-LOGIN:1234-5678')).toBe('12345678');
    expect(normalizeCode('1234567')).toBeNull();
    expect(normalizeCode('abcdefgh')).toBeNull();
  });
});

describe.skipIf(!url)('вход работника по коду от мастера', () => {
  it('выдать код работнику; диспетчеру нельзя', async () => {
    const res = await t.api.call('admin', 'POST', `/people/${ids.w}/login-code`);
    expect(res.status).toBe(200);
    expect(res.body.code).toMatch(/^\d{8}$/);
    expect(res.body.qr).toBe(`URBELYX-STAFF-LOGIN:${res.body.code}`);
    const { rows } = await t.admin.query(`select count(*)::int as n from auth.login_codes where person_id = $1`, [ids.w]);
    expect(rows[0].n).toBe(1);
    const disp = await t.api.call('admin', 'POST', `/people/${ids.d}/login-code`);
    expect([disp.status, disp.body.code]).toEqual([409, 'not_worker']);
  });

  it('код входит один раз; новый код отменяет прежний; просроченный не входит', async () => {
    const first = (await t.api.call('admin', 'POST', `/people/${ids.w}/login-code`)).body.code;
    const second = (await t.api.call('admin', 'POST', `/people/${ids.w}/login-code`)).body;
    expect((await byCode(first)).body.code).toBe('invalid_code');
    const ok = await byCode(second.qr);
    expect(ok.status).toBe(200);
    expect((await t.api.raw('GET', '/me', undefined, ok.body.token)).body.userId).toBe(ids.w);
    expect((await byCode(second.code)).status).toBe(401);
    const old = (await t.api.call('admin', 'POST', `/people/${ids.w}/login-code`)).body.code;
    await t.admin.query(`update auth.login_codes set expires_at = now() - interval '1 second' where person_id = $1 and used_at is null`, [ids.w]);
    expect((await byCode(old)).status).toBe(401);
    const j = await t.admin.query(`select count(*)::int as n from audit.journal where action = 'auth.login_code_issued' and object_id = $1`, [ids.w]);
    expect(j.rows[0].n).toBeGreaterThanOrEqual(4);
  });

  it('отключённый работник по коду не входит', async () => {
    const code = (await t.api.call('admin', 'POST', `/people/${ids.w}/login-code`)).body.code;
    await t.api.call('admin', 'PATCH', `/people/${ids.w}`, { active: false, reason: 'Проверка' });
    expect((await byCode(code)).status).toBe(401);
    await t.api.call('admin', 'PATCH', `/people/${ids.w}`, { active: true, reason: 'Проверка' });
  });

  it('вход приложения продлевается при использовании; панели — нет', async () => {
    const code = (await t.api.call('admin', 'POST', `/people/${ids.w}/login-code`)).body.code;
    const token = (await byCode(code)).body.token;
    await t.admin.query(
      `update auth.sessions set expires_at = now() + interval '1 day', last_seen_at = now() - interval '1 hour' where person_id = $1`, [ids.w]);
    await t.api.raw('GET', '/me', undefined, token);
    const { rows } = await t.admin.query(
      `select expires_at > now() + interval '29 days' as long from auth.sessions where person_id = $1 and revoked_at is null`, [ids.w]);
    expect(rows.every((r) => r.long)).toBe(true);
    const adminSessions = await t.admin.query(
      `select max(expires_at) < now() + interval '13 hours' as short from auth.sessions where client = 'web'`);
    expect(adminSessions.rows[0].short).toBe(true);
  });
});
