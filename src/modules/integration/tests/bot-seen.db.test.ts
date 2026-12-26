// Бот жителей в списке подключений: пропал или работает, но жителей не слышит — люди об этом узнают.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';

let t: TestDb;
let orgId: string;
let bot: string;
let agent: string;

const poll = async (query = '') => expect((await t.api.raw('GET', `/channel/outbox?wait=0${query}`, undefined, bot)).status).toBe(200);
/** Подключение глазами сотрудника: не доходит ли; undefined — в списке его нет. */
const stale = async (connector: string) =>
  ((await t.api.call('admin', 'GET', '/integration/status')).body.items as { connector: string; stale: boolean }[]).find((x) => x.connector === connector)?.stale;
const heartbeat = (shift: string) =>
  t.admin.query(`update integration.connectors set last_heartbeat_at = now() + $2::interval where org_id = $1`, [orgId, shift]);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест бота');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('бот жителей в списке подключений', () => {
  it('пока бот ни разу не приходил, его в списке нет; пришёл за сообщениями — на связи', async () => {
    expect(await stale('messenger')).toBeUndefined();
    await poll();
    expect(await stale('messenger')).toBe(false);
  });

  it('бот пропал: видно через пять минут, а агент, который приходит раз в пять минут, за это время не считается пропавшим', async () => {
    await t.api.raw('POST', '/integration/heartbeat', { connector: 'accounting', agentVersion: '0.4.0', sourceReachable: true, queueLength: 0 }, agent);
    await poll();
    await heartbeat('-4 minutes');
    expect([await stale('messenger'), await stale('accounting')]).toEqual([false, false]);
    await heartbeat('-6 minutes');
    expect([await stale('messenger'), await stale('accounting')]).toEqual([true, false]);
    await poll();
    expect(await stale('messenger')).toBe(false);
  });

  it('бот приходит, но сам говорит, что жителей не слышит, — видно сразу, и так же сразу проходит', async () => {
    await poll('&silent=true');
    expect(await stale('messenger')).toBe(true);
    await poll();
    expect(await stale('messenger')).toBe(false);
  });

  it('часы сервера спешили и их поправили: пропажу бота это не прячет', async () => {
    await heartbeat('3 hours');
    await poll();
    await heartbeat('-6 minutes');
    expect(await stale('messenger')).toBe(true);
    await heartbeat('3 hours');
    await poll();
    const { rows } = await t.admin.query(`select last_heartbeat_at <= now() as ok from integration.connectors where org_id = $1 and connector = 'messenger'`, [orgId]);
    expect(rows[0].ok).toBe(true);
  });
});
