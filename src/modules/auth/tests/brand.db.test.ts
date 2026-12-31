// Название из настройки сервера во всех текстах сотруднику: коды, отказ во входе, бот MAX, уведомление.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../index.ts';
import { runPush } from '../../push/index.ts';
import { PASSWORD, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let bot = '';
let n = 0;
let person = '';
const run = Date.now().toString(36);
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const write = (text: string) => t.api.raw('POST', '/channel/events', {
  eventId: `b-${run}-${++n}`, channel: 'max', kind: 'started', chat: { id: `b-${run}`, kind: 'dialog' }, sender: { id: `b-${run}` },
  text: `/start ${text}`, sentAt: new Date().toISOString(),
}, bot);
async function botSaid(): Promise<string> {
  const { items } = (await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot)).body;
  for (const m of items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return items.map((m: { text: string }) => m.text).join('\n');
}

beforeAll(async () => {
  if (!url) return;
  process.env.BRAND_NAME = 'Ядро';
  process.env.MAX_BOT_URL = 'https://max.ru/test_bot';
  t = await setupDb();
  bot = (await issueAgentKey(t.appPool, await seedOrg(t, 'Тест названия'), 'бот', 'messenger')).token;
  person = (await admin('POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', person, 'd');
});
afterAll(async () => {
  delete process.env.BRAND_NAME;
  delete process.env.MAX_BOT_URL;
  await t?.close();
});

describe.skipIf(!url)('название «Ядро» в текстах сотруднику', () => {
  it('запись в приложении с кодами', async () => {
    const { uri } = (await t.api.call('d', 'POST', '/auth/second-factor/setup')).body;
    expect(decodeURIComponent(uri)).toContain(`otpauth://totp/Ядро:${t.api.login('d')}?`);
    expect(new URL(uri).searchParams.get('issuer')).toBe('Ядро');
  });

  it('бот MAX: устаревшая ссылка, вопрос о входе, проверка связи', async () => {
    await admin('PATCH', '/settings', { messengerLogin: true });
    await write('link_00000000');
    expect(await botSaid()).toBe('Ссылка устарела. Откройте её заново в приложении «Ядро»');
    await write((await t.api.call('d', 'POST', '/me/messenger')).body.start);
    await botSaid();
    await write((await t.api.raw('POST', '/auth/messenger/start', { channel: 'max', deviceId: `brand-${run}-0001`, deviceName: 'Тест' })).body.start);
    expect(await botSaid()).toContain('вход в приложение «Ядро» на телефоне «Тест»');
    await admin('POST', `/people/${person}/messenger/max/test`);
    expect(await botSaid()).toMatch(/^Проверка связи из программы «Ядро» от «/);
  });

  it('уведомление о проверке связи', async () => {
    const got: string[] = [];
    await t.api.call('d', 'PUT', '/me/device', { provider: 'fcm', token: `brand-token-${run}-aaaaaaaaaaaaaaaa` });
    await admin('POST', `/people/${person}/push-test`);
    await runPush(t.appPool, { send: async (m) => (got.push(m.data.body ?? ''), { ok: true }) }, { warn: () => undefined });
    expect(got).toContain('Уведомления программы «Ядро» до вас доходят. Отвечать не нужно');
  });

  it('вход в панель без подтверждённого телефона', async () => {
    await admin('PATCH', '/settings', { secondFactorRoles: ['dispatcher'] });
    const res = await t.api.raw('POST', '/auth/login', { login: t.api.login('d'), password: PASSWORD, client: 'web' });
    expect(res.body).toMatchObject({ code: 'trusted_device_required', message: 'Сначала войдите в приложение «Ядро» на телефоне — его подтвердит начальник или кадровик' });
  });
});
