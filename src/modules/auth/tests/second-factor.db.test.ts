import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { codeAt, stepAt } from '../service/totp.ts';

let t: TestDb;
const ids: Record<string, string> = {};
let secret = '';
let lastStep = 0;
const freshCode = () => {
  lastStep = Math.max(lastStep + 1, stepAt(Date.now()) - 1);
  return codeAt(secret, lastStep);
};
const signIn = (name: string, code?: string) =>
  t.api.raw('POST', '/auth/login', { login: t.api.login(name), password: PASSWORD, client: 'web', ...(code ? { code } : {}) });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест аутентификатор');
  ids.d = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', ids.d, 'd');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('приложение-аутентификатор по желанию', () => {
  it('подключение: секрет → код → включён', async () => {
    expect((await t.api.call('d', 'GET', '/auth/second-factor')).body).toEqual({ enabled: false, required: false });
    const setup = await t.api.call('d', 'POST', '/auth/second-factor/setup');
    expect(setup.body.uri).toMatch(/^otpauth:\/\/totp\/Urbelyx%3A/);
    secret = setup.body.secret;
    expect((await t.api.call('d', 'POST', '/auth/second-factor/confirm', { code: '000000' })).body.code).toBe('invalid_code');
    expect((await t.api.call('d', 'POST', '/auth/second-factor/confirm', { code: freshCode() })).status).toBe(204);
    expect((await t.api.call('d', 'POST', '/auth/second-factor/setup')).status).toBe(409);
  });

  it('вход в панель: без кода — ожидание (202), неверный код — invalid_code, верный — вход; повтор не проходит', async () => {
    const wait = await signIn('d');
    expect(wait.status).toBe(202);
    expect(wait.body.number).toMatch(/^\d{2}$/);
    const wrong = await signIn('d', '000000');
    expect([wrong.status, wrong.body.code]).toEqual([401, 'invalid_code']);
    const code = freshCode();
    expect((await signIn('d', code)).status).toBe(200);
    expect((await signIn('d', code)).body.code).toBe('invalid_code');
    const confirmed = await t.api.raw('POST', '/auth/login/confirm', { challenge: wait.body.challenge, code: freshCode() });
    expect(confirmed.status).toBe(200);
    expect((await t.api.raw('POST', '/auth/login/confirm', { challenge: wait.body.challenge })).body.code).toBe('challenge_expired');
    await t.admin.query(`update auth.credentials set failed_count = 0 where person_id = $1`, [ids.d]);
  });

  it('администратор сбрасывает (потерян телефон) — вход снова по паролю', async () => {
    expect((await t.api.call('admin', 'DELETE', `/people/${ids.d}/second-factor`)).status).toBe(204);
    expect((await signIn('d')).status).toBe(200);
  });
});
