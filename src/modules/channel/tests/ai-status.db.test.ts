// Отвечает ли ИИ-сервис: причина, с какого времени, кому видно. Обращения изображены строками очереди, данные выдуманные.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let orgId: string;
let dialogId: string;
let ai: string;
const status = async () => (await t.api.call('admin', 'GET', '/ai/status')).body;
const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
/** Обращение к ИИ столько минут назад: error null — ответил; answered false — никто не ответил. */
async function tried(minutesAgo: number, state: string, error: string | null = null, answered = true) {
  await t.admin.query(
    `insert into channel.ai_requests (org_id, dialog_id, batch, text, status, error, created_at, deadline_at, answered_at)
     values ($1, $2, 1, 'выдуманный текст', $3, $4, $5::timestamptz, $5, case when $6 then $5::timestamptz end)`,
    [orgId, dialogId, state, error, at(minutesAgo), answered]);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест состояния ИИ');
  ai = (await issueAgentKey(t.appPool, orgId, 'помощник', 'assistant')).token;
  const bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  const chat = { id: 'status-1', kind: 'dialog' };
  await t.api.raw('POST', '/channel/events', { eventId: 's1', channel: 'max', kind: 'message', chat, sender: { id: 's1', name: 'Тест' }, sentAt: at(0), text: 'здравствуйте' }, bot);
  dialogId = (await t.admin.query('select id from channel.dialogs where org_id = $1', [orgId])).rows[0].id;
});
afterAll(async () => t?.close());
beforeEach(async () => { if (url) await t.admin.query('delete from channel.ai_requests where org_id = $1', [orgId]); });

describe.skipIf(!url)('состояние ИИ-сервиса', () => {
  it('галочки выключены — off; включена, но не обращались — unknown', async () => {
    expect(await status()).toMatchObject({ state: 'off', reason: null, since: null, lastTriedAt: null });
    await t.api.call('admin', 'PATCH', '/settings', { residentAi: true });
    expect((await status()).state).toBe('unknown');
  });

  it('лимит или ключ — с первого отказа, время — от первой неудачи после последнего ответа', async () => {
    await tried(90, 'failed', 'timeout');
    await tried(60, 'answered');
    await tried(50, 'failed', 'quota');
    await tried(10, 'failed', 'quota');
    const s = await status();
    expect(s).toMatchObject({ state: 'failing', reason: 'quota' });
    expect(Date.parse(s.since)).toBeLessThan(Date.now() - 49 * 60_000);
    expect(Date.parse(s.since)).toBeGreaterThan(Date.now() - 51 * 60_000);
    expect(Date.parse(s.lastTriedAt)).toBeGreaterThan(Date.now() - 11 * 60_000);
    await tried(5, 'failed', 'auth');
    expect((await status()).reason).toBe('auth');
    await tried(1, 'answered');
    expect(await status()).toMatchObject({ state: 'ok', reason: null, since: null });
  });

  it('связь — только после трёх подряд; опоздавший ответ тоже неудача, ответ не по форме — нет', async () => {
    await tried(30, 'failed', 'network');
    await tried(20, 'late');
    expect((await status()).state).toBe('ok');
    await tried(10, 'failed', 'timeout');
    expect(await status()).toMatchObject({ state: 'failing', reason: 'network' });
    await tried(5, 'failed', 'bad_label');
    expect((await status()).state).toBe('ok');
  });

  it('никто не забирает — молчит программа помощника; дописанное жителем не считается', async () => {
    for (const m of [30, 20, 10]) await tried(m, 'waiting', null, false);
    await tried(5, 'stale', null, false);
    expect(await status()).toMatchObject({ state: 'failing', reason: 'helper' });
  });

  it('видит только тот, кто меняет настройки', async () => {
    expect((await t.api.raw('GET', '/ai/status', undefined, ai)).status).toBe(403);
    const id = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'], memberships: [] })).body.id as string;
    await t.api.enroll('admin', id, 'dispatcher');
    expect((await t.api.call('dispatcher', 'GET', '/ai/status')).status).toBe(403);
  });
});
