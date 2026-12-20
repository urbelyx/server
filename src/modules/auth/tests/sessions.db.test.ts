import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runAuthCleanup } from '../index.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const signIn = (name: string, password = PASSWORD, client = 'android') =>
  t.api.raw('POST', '/auth/login', { login: t.api.login(name), password, client });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест входы');
  ids.w = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Входы', roles: ['worker'] })).body.id;
  await t.api.enroll('admin', ids.w, 'w');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('входы: список, завершение с другого устройства, журнал попыток', () => {
  it('свои входы: видно устройство и адрес, отмечен текущий; другой можно закрыть', async () => {
    const phone = (await signIn('w')).body.token;
    const web = (await signIn('w', PASSWORD, 'web')).body.token;
    const list = await t.api.raw('GET', '/me/sessions', undefined, web);
    expect(list.status).toBe(200);
    const mine = list.body.items.filter((s: { current: boolean }) => s.current);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ client: 'web', ip: '127.0.0.1' });
    const other = list.body.items.find((s: { client: string; current: boolean }) => s.client === 'android' && !s.current);
    expect((await t.api.raw('DELETE', `/me/sessions/${other.id}`, undefined, web)).status).toBe(204);
    expect((await t.api.raw('GET', '/me', undefined, phone)).status).toBe(401);
    expect((await t.api.raw('DELETE', `/me/sessions/${other.id}`, undefined, web)).status).toBe(404);
  });

  it('чужой вход своим ключом не закрыть', async () => {
    const web = (await signIn('w', PASSWORD, 'web')).body.token;
    const adminSessions = await t.api.call('admin', 'GET', '/me/sessions');
    const adminId = adminSessions.body.items[0].id;
    expect((await t.api.raw('DELETE', `/me/sessions/${adminId}`, undefined, web)).status).toBe(404);
    expect((await t.api.call('admin', 'GET', '/me')).status).toBe(200);
  });

  it('администратор видит входы сотрудника и закрывает все (потерян телефон); пароль прежний', async () => {
    const a = (await signIn('w')).body.token;
    const b = (await signIn('w')).body.token;
    const list = await t.api.call('admin', 'GET', `/people/${ids.w}/sessions`);
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBeGreaterThanOrEqual(2);
    expect(list.body.items.every((s: { current: boolean }) => !s.current)).toBe(true);
    const one = list.body.items[0].id;
    expect((await t.api.call('admin', 'DELETE', `/people/${ids.w}/sessions/${one}`)).status).toBe(204);
    expect((await t.api.call('admin', 'DELETE', `/people/${ids.w}/sessions`)).status).toBe(204);
    expect((await t.api.raw('GET', '/me', undefined, a)).status).toBe(401);
    expect((await t.api.raw('GET', '/me', undefined, b)).status).toBe(401);
    expect((await signIn('w')).status).toBe(200);
    const { rows } = await t.admin.query(`select action from audit.journal where object_id = $1 and action like 'auth.session%'`, [ids.w]);
    expect(rows.map((r) => r.action).sort()).toEqual(expect.arrayContaining(['auth.session_ended', 'auth.sessions_ended']));
  });

  it('сотрудник без права управлять людьми чужие входы не видит', async () => {
    const token = (await signIn('w')).body.token;
    const admins = await t.admin.query(`select person_id from auth.credentials where login = $1`, [t.api.login('admin')]);
    const res = await t.api.raw('GET', `/people/${admins.rows[0].person_id}/sessions`, undefined, token);
    expect(res.status).toBe(403);
    expect((await t.api.raw('GET', `/people/${ids.w}/logins`, undefined, token)).status).toBe(403);
  });

});

describe.skipIf(!url)('входы: журнал попыток и отметки адреса', () => {
  it('журнал попыток входа: результат, устройство и адрес; старше 30 дней стирается', async () => {
    await signIn('w', 'wrong-password');
    await signIn('w');
    const res = await t.api.call('admin', 'GET', `/people/${ids.w}/logins?limit=5`);
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({ result: 'success', client: 'android', ip: '127.0.0.1' });
    expect(res.body.items[1]).toMatchObject({ result: 'wrong_password' });
    expect(res.body.items.length).toBeLessThanOrEqual(5);
    await t.admin.query(`update auth.login_events set at = now() - interval '31 days' where person_id = $1`, [ids.w]);
    await t.admin.query(
      `update auth.sessions set created_at = now() - interval '31 days', last_seen_at = null where person_id = $1`, [ids.w]);
    await runAuthCleanup(t.appPool);
    const left = await t.admin.query(`select count(*)::int as n from auth.login_events where person_id = $1`, [ids.w]);
    expect(left.rows[0].n).toBe(0);
    const ips = await t.admin.query(`select count(*)::int as n from auth.sessions where person_id = $1 and created_ip is not null`, [ids.w]);
    expect(ips.rows[0].n).toBe(0);
  });

  it('запрос с ключом отмечает время и адрес входа', async () => {
    const token = (await signIn('w')).body.token;
    await t.api.raw('GET', '/me', undefined, token);
    const { rows } = await t.admin.query(
      `select host(last_ip) as ip, last_seen_at from auth.sessions where person_id = $1 order by created_at desc limit 1`, [ids.w]);
    expect(rows[0]).toMatchObject({ ip: '127.0.0.1' });
    expect(rows[0].last_seen_at).not.toBeNull();
  });
});
