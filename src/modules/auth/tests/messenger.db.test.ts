// Вход через MAX и привязка MAX к сотруднику на настоящей базе: приложение → бот → приложение.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let bot: string;
let n = 0;
const run = Date.now().toString(36);
const ids: Record<string, string> = {};
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const started = (sender: string, payload: string) => t.api.raw('POST', '/channel/events', {
  eventId: `m-${run}-${++n}`, channel: 'max', kind: 'started', chat: { id: `c-${run}-${sender}`, kind: 'dialog' }, sender: { id: `${run}-${sender}` },
  text: `/start ${payload}`, sentAt: new Date().toISOString(),
}, bot);
const press = (sender: string, action: string) => t.api.raw('POST', '/channel/events', {
  eventId: `m-${run}-${++n}`, channel: 'max', kind: 'button', chat: { id: `c-${run}-${sender}`, kind: 'dialog' }, sender: { id: `${run}-${sender}` },
  button: action, sentAt: new Date().toISOString(),
}, bot);
type Said = { text: string; buttons: { text: string; action: string }[][] };
async function botFull(): Promise<Said[]> {
  const out = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  for (const m of out.body.items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return out.body.items;
}
const botSaid = async () => (await botFull()).map((m) => m.text);
/** Сотрудник открыл ссылку и нажал число (верное или нет). */
async function confirm(startParam: string, match: string, right = true): Promise<string> {
  await started('u-w', startParam);
  const [ask] = await botFull();
  const nums = ask!.buttons[0]!.map((b) => b.text);
  expect(nums).toHaveLength(3);
  expect(nums).toContain(match);
  const pick = ask!.buttons[0]!.find((b) => (b.text === match) === right)!;
  await press('u-w', pick.action);
  return (await botSaid())[0]!;
}
const start = () => t.api.raw('POST', '/auth/messenger/start', { channel: 'max', deviceId: 'dev-messenger-000001', deviceName: 'Тест телефон' });
const poll = (requestToken: string) => t.api.raw('POST', '/auth/messenger/poll', { requestToken });

beforeAll(async () => {
  if (!url) return;
  process.env.MAX_BOT_URL = 'https://max.ru/test_bot';
  t = await setupDb();
  const orgId = await seedOrg(t, 'Тест входа через MAX');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  ids.w = (await admin('POST', '/people', { name: 'Тест Работник', roles: ['worker'] })).body.id;
  await admin('PUT', `/people/${ids.w}/credentials`, { login: `max.${run}`, temporaryPassword: 'Времен-пароль-1' });
  const first = await t.api.raw('POST', '/auth/login', { login: `max.${run}`, password: 'Времен-пароль-1', client: 'android' });
  await t.api.raw('POST', '/auth/password', { currentPassword: 'Времен-пароль-1', newPassword: 'Новый-пароль-22' }, first.body.token);
});
afterAll(async () => {
  delete process.env.MAX_BOT_URL;
  await t?.close();
});

describe.skipIf(!url)('вход через MAX', () => {
  it('каналы и ссылка входа; без галочки бот отказывает', async () => {
    expect((await t.api.raw('GET', '/auth/messenger/channels')).body.items).toEqual([{ channel: 'max', title: 'MAX', botUrl: 'https://max.ru/test_bot' }]);
    const s = (await start()).body;
    expect(s.start).toMatch(/^login_\d{8}$/);
    expect(s.link).toBe(`https://max.ru/test_bot?start=${s.start}`);
    expect((await poll(s.requestToken)).status).toBe(202);
    expect((await started('u-w', s.start)).status).toBe(202);
    expect((await botSaid())[0]).toContain('выключен');
    const r = await poll(s.requestToken);
    expect([r.status, r.body.code]).toEqual([403, 'messenger_login_disabled']);
    const { rows } = await t.admin.query(`select count(*)::int as n from channel.residents where external_id = $1`, [`${run}-u-w`]);
    expect(rows[0].n).toBe(0);
  });

  it('привязка MAX, вход один раз, отвязка', async () => {
    expect((await admin('PATCH', '/settings', { messengerLogin: true })).body.messengerLogin).toBe(true);
    const unlinked = (await start()).body;
    await started('u-w', unlinked.start);
    expect((await botSaid())[0]).toContain('не привязан');
    expect((await poll(unlinked.requestToken)).body.code).toBe('messenger_not_linked');

    const worker = await t.api.raw('POST', '/auth/login', { login: `max.${run}`, password: 'Новый-пароль-22', client: 'android' });
    const link = await t.api.raw('POST', '/me/messenger', undefined, worker.body.token);
    expect(link.body.start).toMatch(/^link_\d{8}$/);
    await started('u-w', link.body.start);
    expect((await botSaid())[0]).toContain('MAX привязан: Тест Работник');
    expect((await t.api.raw('GET', '/me/messenger', undefined, worker.body.token)).body.items).toHaveLength(1);
    expect((await admin('POST', `/people/${ids.w}/messenger/max/test`)).status).toBe(202);
    expect((await botSaid())[0]).toContain('Проверка связи');
    expect((await admin('GET', `/people/${ids.w}/messenger`)).body.items[0].lastTestAt).toBeTruthy();
    await started('u-w', link.body.start);
    expect((await botSaid())[0]).toContain('устарела');

    const s = (await start()).body;
    expect(s.matchCode).toMatch(/^\d{2}$/);
    const wrong = (await start()).body;
    expect(await confirm(wrong.start, wrong.matchCode, false)).toContain('Число не то');
    expect((await poll(wrong.requestToken)).body.code).toBe('messenger_wrong_match');
    expect(await confirm(s.start, s.matchCode)).toContain('Вход подтверждён: Тест Работник');
    const ok = await poll(s.requestToken);
    expect(ok.status).toBe(200);
    expect((await t.api.raw('GET', '/me', undefined, ok.body.token)).body.userId).toBe(ids.w);
    expect((await poll(s.requestToken)).status).toBe(401);
    const j = await t.admin.query(`select details from audit.journal where action = 'auth.login' and object_id = $1 order by created_at desc limit 1`, [ids.w]);
    expect(j.rows[0].details).toMatchObject({ client: 'android', by: 'messenger' });

    expect((await admin('DELETE', `/people/${ids.w}/messenger/max`)).status).toBe(204);
    const again = (await start()).body;
    await started('u-w', again.start);
    expect((await botSaid())[0]).toContain('не привязан');
  });

});

describe.skipIf(!url)('вход через MAX: отказы', () => {
  it('устаревшая ссылка не подтверждается; отключённый сотрудник не входит', async () => {
    const worker = await t.api.raw('POST', '/auth/login', { login: `max.${run}`, password: 'Новый-пароль-22', client: 'android' });
    await started('u-w', (await t.api.raw('POST', '/me/messenger', undefined, worker.body.token)).body.start);
    await botSaid();
    const old = (await start()).body;
    await t.admin.query(`update auth.messenger_logins set expires_at = now() - interval '1 second' where state = 'pending'`);
    await started('u-w', old.start);
    expect((await botSaid())[0]).toContain('устарела');
    expect((await poll(old.requestToken)).status).toBe(401);
    const s = (await start()).body;
    await confirm(s.start, s.matchCode);
    await admin('PATCH', `/people/${ids.w}`, { active: false, reason: 'Проверка' });
    expect((await poll(s.requestToken)).status).toBe(403);
    await admin('PATCH', `/people/${ids.w}`, { active: true, reason: 'Проверка' });
  });

  it('без адреса бота вход через MAX не настроен', async () => {
    const saved = process.env.MAX_BOT_URL;
    delete process.env.MAX_BOT_URL;
    expect((await t.api.raw('GET', '/auth/messenger/channels')).body.items).toEqual([]);
    expect((await start()).status).toBe(404);
    process.env.MAX_BOT_URL = saved;
  });
});
