import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runPushFor, type Sender } from '../../push/index.ts';
import { codeAt, stepAt } from '../service/totp.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const s: Record<string, string> = {};
const DEVICE = 'device-0123456789abcdef';
const phone = (name: string, deviceId = DEVICE) =>
  t.api.raw('POST', '/auth/login', { login: t.api.login(name), password: PASSWORD, client: 'android', deviceId, deviceName: 'Samsung A52' });
const web = (name: string) => t.api.raw('POST', '/auth/login', { login: t.api.login(name), password: PASSWORD, client: 'web' });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест доверенный телефон');
  ids.d = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  ids.e = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Второй', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', ids.d, 'd');
  await t.api.enroll('admin', ids.e, 'e');
  s.oldWeb = (await web('d')).body.token;
  await t.api.call('admin', 'PATCH', '/settings', { secondFactorRoles: ['dispatcher'] });
});
afterAll(async () => t?.close());

describe.skipIf(!url)('доверенный телефон', () => {
  it('новый телефон ждёт подтверждения: работать нельзя, видно, кто подтвердит', async () => {
    const res = await phone('d');
    expect([res.status, res.body.deviceApproval]).toEqual([200, 'pending']);
    s.phone = res.body.token;
    const blocked = await t.api.raw('GET', '/tasks', undefined, s.phone);
    expect([blocked.status, blocked.body.code]).toEqual([403, 'device_approval_required']);
    const me = await t.api.raw('GET', '/me/trusted-device', undefined, s.phone);
    expect(me.body.state).toBe('pending');
    expect(me.body.waitingFor).toContain('Администратор');
    expect((await web('d')).body.code).toBe('device_pending');
    expect((await web('e')).body.code).toBe('trusted_device_required');
  });

  it('администратор подтверждает; телефон один раз получает секрет и работает', async () => {
    const list = await t.api.call('admin', 'GET', '/people/devices');
    const item = list.body.items.find((x: { personId: string }) => x.personId === ids.d);
    expect(item).toMatchObject({ name: 'Samsung A52', state: 'pending', personName: 'Тест Диспетчер' });
    s.deviceId = item.id;
    expect((await t.api.call('admin', 'POST', `/people/${ids.d}/devices/${item.id}/approve`)).status).toBe(204);
    const first = await t.api.raw('GET', '/me/trusted-device', undefined, s.phone);
    expect(first.body.state).toBe('approved');
    s.secret = first.body.secret;
    expect(s.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect((await t.api.raw('GET', '/me/trusted-device', undefined, s.phone)).body.secret).toBeUndefined();
    expect((await t.api.raw('GET', '/tasks', undefined, s.phone)).status).toBe(200);
    expect((await phone('d')).body.deviceApproval).toBe('approved');
  });

  it('старый вход панели без второго шага — войти заново', async () => {
    const res = await t.api.raw('GET', '/tasks', undefined, s.oldWeb);
    expect([res.status, res.body.code]).toEqual([403, 'second_factor_required']);
    expect((await t.api.raw('GET', '/me', undefined, s.oldWeb)).status).toBe(200);
  });
});

describe.skipIf(!url)('уведомления входа', () => {
  it('«Вход в панель» — на телефон самого человека, без адреса; новый телефон — подтверждающим', async () => {
    const sent: { token: string; data: Record<string, string> }[] = [];
    const sender: Sender = { send: async (m) => (sent.push(m), { ok: true }) };
    expect((await t.api.raw('PUT', '/me/device', { provider: 'fcm', token: 'phone-token-aaaaaaaaaaaaaaaa' }, s.phone)).status).toBe(204);
    expect((await t.api.call('admin', 'PUT', '/me/device', { provider: 'fcm', token: 'admin-token-aaaaaaaaaaaaaaaa' })).status).toBe(204);
    await runPushFor(t.appPool, orgId, sender, { warn: () => undefined });
    sent.length = 0;
    await web('d');
    await phone('e', 'device-e-0123456789abcdef');
    await runPushFor(t.appPool, orgId, sender, { warn: () => undefined });
    expect(sent).toContainEqual(expect.objectContaining({ token: 'phone-token-aaaaaaaaaaaaaaaa', data: expect.objectContaining({ type: 'login_request', lockText: 'Вход в панель' }) }));
    expect(sent).toContainEqual(expect.objectContaining({ token: 'admin-token-aaaaaaaaaaaaaaaa', data: expect.objectContaining({ type: 'device_pending' }) }));
    expect(JSON.stringify(sent)).not.toMatch(/127\.0\.0\.1/);
    await t.admin.query(`update auth.login_challenges set state = 'used' where person_id = $1`, [ids.d]);
  });
});

describe.skipIf(!url)('вход в панель с подтверждением на телефоне', () => {
  const pick = async () => (await t.api.raw('GET', '/me/login-requests', undefined, s.phone)).body.items[0];

  it('не то число — отказ', async () => {
    const wait = await web('d');
    expect(wait.status).toBe(202);
    const req = await pick();
    expect(req.choices).toContain(wait.body.number);
    expect(req.where).toMatch(/^Панель/);
    const other = req.choices.find((n: string) => n !== wait.body.number);
    expect((await t.api.raw('POST', `/me/login-requests/${req.id}`, { decision: 'approve', number: other }, s.phone)).status).toBe(204);
    expect((await t.api.raw('POST', '/auth/login/confirm', { challenge: wait.body.challenge })).body.code).toBe('login_denied');
  });

  it('«Да, это я» с верным числом — вход; ожидание — 202; ключ выдаётся один раз', async () => {
    const wait = await web('d');
    expect((await t.api.raw('POST', '/auth/login/confirm', { challenge: wait.body.challenge })).status).toBe(202);
    const req = await pick();
    await t.api.raw('POST', `/me/login-requests/${req.id}`, { decision: 'approve', number: wait.body.number }, s.phone);
    const ok = await t.api.raw('POST', '/auth/login/confirm', { challenge: wait.body.challenge });
    expect(ok.status).toBe(200);
    expect((await t.api.raw('GET', '/tasks', undefined, ok.body.token)).status).toBe(200);
    expect((await t.api.raw('POST', '/auth/login/confirm', { challenge: wait.body.challenge })).status).toBe(401);
  });

  it('код из приложения Urbelyx вместо кнопки; больше 3 ожидающих — 429', async () => {
    const wait = await web('d');
    const code = codeAt(s.secret!, stepAt(Date.now()));
    expect((await t.api.raw('POST', '/auth/login/confirm', { challenge: wait.body.challenge, code })).status).toBe(200);
    await web('d');
    await web('d');
    await web('d');
    expect((await web('d')).status).toBe(429);
  });

  it('отвязать телефон — входы с него закрываются', async () => {
    expect((await t.api.call('admin', 'DELETE', `/people/${ids.d}/devices/${s.deviceId}`)).status).toBe(204);
    expect((await t.api.raw('GET', '/me', undefined, s.phone)).status).toBe(401);
    await t.api.call('admin', 'PATCH', '/settings', { secondFactorRoles: [] });
  });
});
