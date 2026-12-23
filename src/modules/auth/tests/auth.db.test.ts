import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const signIn = (name: string, password: string) =>
  t.api.raw('POST', '/auth/login', { login: t.api.login(name), password, client: 'android' });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест вход');
  ids.w = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Вход', roles: ['dispatcher'] })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('вход по логину и паролю', () => {
  it('без ключа и с выдуманным ключом — 401', async () => {
    expect((await t.api.raw('GET', '/me')).status).toBe(401);
    expect((await t.api.raw('GET', '/me', undefined, 'made-up-token')).status).toBe(401);
  });

  it('временный пароль: до смены доступны только смена пароля, выход и «кто я»', async () => {
    await t.api.call('admin', 'PUT', `/people/${ids.w}/credentials`, { login: t.api.login('w'), temporaryPassword: 'temporary-1' });
    const s = await signIn('w', 'temporary-1');
    expect(s.body.mustChangePassword).toBe(true);
    expect((await t.api.raw('GET', '/me', undefined, s.body.token)).status).toBe(200);
    const blocked = await t.api.raw('GET', '/tasks', undefined, s.body.token);
    expect(blocked.body.code).toBe('password_change_required');
    const changed = await t.api.raw('POST', '/auth/password', { currentPassword: 'temporary-1', newPassword: PASSWORD }, s.body.token);
    expect(changed.status).toBe(204);
    expect((await t.api.raw('GET', '/tasks', undefined, s.body.token)).status).toBe(200);
  });

  it('неизвестный логин и неверный пароль — одинаковый ответ', async () => {
    const unknown = await t.api.raw('POST', '/auth/login', { login: 'nobody.here', password: 'x', client: 'web' });
    const wrong = await signIn('w', 'wrong-password');
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(unknown.body.code).toBe(wrong.body.code);
  });

  it('пять неверных паролей — вход закрыт даже с верным', async () => {
    for (let i = 0; i < 4; i++) await signIn('w', 'wrong-password');
    expect((await signIn('w', PASSWORD)).status).toBe(429);
    await t.admin.query(`update auth.credentials set locked_until = null where person_id = $1`, [ids.w]);
    expect((await signIn('w', PASSWORD)).status).toBe(200);
  });

});

describe.skipIf(!url)('вход: выход, смена пароля, отключение', () => {
  it('выход закрывает ключ, смена пароля закрывает другие входы', async () => {
    const a = (await signIn('w', PASSWORD)).body.token;
    const b = (await signIn('w', PASSWORD)).body.token;
    expect((await t.api.raw('POST', '/auth/logout', undefined, a)).status).toBe(204);
    expect((await t.api.raw('GET', '/me', undefined, a)).status).toBe(401);
    await t.api.raw('POST', '/auth/password', { currentPassword: PASSWORD, newPassword: 'another-pass-2' }, b);
    const c = (await signIn('w', 'another-pass-2')).body.token;
    await t.api.raw('POST', '/auth/password', { currentPassword: 'another-pass-2', newPassword: PASSWORD }, c);
    expect((await t.api.raw('GET', '/me', undefined, b)).status).toBe(401);
    expect((await t.api.raw('GET', '/me', undefined, c)).status).toBe(200);
  });

  it('отключённый сотрудник теряет все входы и не может войти', async () => {
    const token = (await signIn('w', PASSWORD)).body.token;
    await t.api.call('admin', 'PATCH', `/people/${ids.w}`, { active: false, reason: 'Проверка' });
    expect((await t.api.raw('GET', '/me', undefined, token)).status).toBe(401);
    expect((await signIn('w', PASSWORD)).status).toBe(401);
  });

  it('в базе нет ни паролей, ни ключей в открытом виде; логин занят — 409', async () => {
    const { rows } = await t.admin.query(`select password_hash from auth.credentials where person_id = $1`, [ids.w]);
    expect(rows[0].password_hash).toMatch(/^scrypt\$/);
    const tokens = await t.admin.query(`select count(*)::int as n from auth.sessions where length(token_hash) = 32`);
    expect(tokens.rows[0].n).toBeGreaterThan(0);
    const other = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Другой', roles: ['worker'] })).body.id;
    const taken = await t.api.call('admin', 'PUT', `/people/${other}/credentials`, { login: t.api.login('w'), temporaryPassword: 'temporary-2' });
    expect(taken.status).toBe(409);
  });
});
