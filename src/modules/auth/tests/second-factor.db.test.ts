import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { codeAt, stepAt } from '../service/totp.ts';

let t: TestDb;
const ids: Record<string, string> = {};
let secret = '';
let lastStep = 0;
/** Новый код, которого ещё не было (шаг строго больше принятого). */
const freshCode = () => {
  lastStep = Math.max(lastStep + 1, stepAt(Date.now()) - 1);
  return codeAt(secret, lastStep);
};
const signIn = (name: string, code?: string) =>
  t.api.raw('POST', '/auth/login', { login: t.api.login(name), password: PASSWORD, client: 'web', ...(code ? { code } : {}) });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест второй шаг');
  ids.d = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', ids.d, 'd');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('второй шаг входа: подключение и вход с кодом', () => {
  it('по умолчанию не обязателен; подключение: секрет → код → включён', async () => {
    expect((await t.api.call('d', 'GET', '/auth/second-factor')).body).toEqual({ enabled: false, required: false });
    const setup = await t.api.call('d', 'POST', '/auth/second-factor/setup');
    expect(setup.status).toBe(200);
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\/Urbelyx%3A/);
    secret = setup.body.secret;
    expect((await t.api.call('d', 'POST', '/auth/second-factor/confirm', { code: '000000' })).body.code).toBe('invalid_code');
    expect((await t.api.call('d', 'POST', '/auth/second-factor/confirm', { code: freshCode() })).status).toBe(204);
    expect((await t.api.call('d', 'GET', '/auth/second-factor')).body.enabled).toBe(true);
    expect((await t.api.call('d', 'POST', '/auth/second-factor/setup')).status).toBe(409);
    const { rows } = await t.admin.query(`select totp_secret from auth.credentials where person_id = $1`, [ids.d]);
    expect(rows[0].totp_secret).toBeTruthy();
  });

  it('вход: без кода — second_factor_required, неверный — invalid_code, верный — вход; повтор кода не проходит', async () => {
    expect((await signIn('d')).body.code).toBe('second_factor_required');
    const wrong = await signIn('d', '000000');
    expect([wrong.status, wrong.body.code]).toEqual([401, 'invalid_code']);
    const code = freshCode();
    const ok = await signIn('d', code);
    expect(ok.status).toBe(200);
    expect(ok.body.mustSetUpSecondFactor).toBe(false);
    expect((await signIn('d', code)).body.code).toBe('invalid_code');
    const ev = await t.api.call('admin', 'GET', `/people/${ids.d}/logins?limit=5`);
    expect(ev.body.items.map((e: { result: string }) => e.result)).toContain('wrong_code');
    await t.admin.query(`update auth.credentials set failed_count = 0 where person_id = $1`, [ids.d]);
  });

  it('администратор сбрасывает второй шаг (потерян телефон) — вход снова по паролю', async () => {
    expect((await t.api.call('admin', 'DELETE', `/people/${ids.d}/second-factor`)).status).toBe(204);
    expect((await signIn('d')).status).toBe(200);
    const j = await t.admin.query(`select 1 from audit.journal where action = 'auth.second_factor_reset' and object_id = $1`, [ids.d]);
    expect(j.rowCount).toBe(1);
  });
});

describe.skipIf(!url)('второй шаг входа: обязателен по роли', () => {
  it('для роли диспетчера обязателен: до подключения только «кто я», выход и подключение', async () => {
    const set = await t.api.call('admin', 'PATCH', '/settings', { secondFactorRoles: ['dispatcher'] });
    expect(set.body.secondFactorRoles).toEqual(['dispatcher']);
    const s = await signIn('d');
    expect(s.body.mustSetUpSecondFactor).toBe(true);
    const token = s.body.token;
    expect((await t.api.raw('GET', '/me', undefined, token)).status).toBe(200);
    const blocked = await t.api.raw('GET', '/tasks', undefined, token);
    expect([blocked.status, blocked.body.code]).toEqual([403, 'second_factor_setup_required']);
    expect((await t.api.raw('GET', '/auth/second-factor', undefined, token)).body).toEqual({ enabled: false, required: true });
    secret = (await t.api.raw('POST', '/auth/second-factor/setup', undefined, token)).body.secret;
    lastStep = 0;
    expect((await t.api.raw('POST', '/auth/second-factor/confirm', { code: freshCode() }, token)).status).toBe(204);
    expect((await t.api.raw('GET', '/tasks', undefined, token)).status).toBe(200);
    const off = await t.api.raw('DELETE', '/auth/second-factor', { code: freshCode() }, token);
    expect([off.status, off.body.code]).toEqual([409, 'second_factor_required_for_role']);
  });

  it('администратор без второго шага, если его роль не в списке, работает как раньше', async () => {
    expect((await t.api.call('admin', 'GET', '/settings')).status).toBe(200);
    await t.api.call('admin', 'PATCH', '/settings', { secondFactorRoles: [] });
  });
});
