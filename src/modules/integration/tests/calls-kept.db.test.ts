// Звонок не должен ни пропасть, ни встать незаметно: что ядро отвечает агенту и что видят люди, когда звонки не доходят.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let token: string;
let orgId: string;
let orgs = 0;
const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
const push = (path: string, body: object) => t.api.raw('POST', `/integration/${path}`, { connector: 'accounting', readAt: minutes(0), ...body }, token);
const call = (externalId: string, extra: object = {}) => ({
  externalId, receivedAt: minutes(-1), topicCode: 'ТЕЧЬ', text: 'Течёт в подвале', address: { text: 'ул. Выдуманная, 1' }, state: 'open', ...extra,
});
const beat = () => push('heartbeat', { readAt: undefined, agentVersion: '0.4.0', sourceReachable: true, queueLength: 0 });
const stale = async () => (await t.api.call(`admin${orgs}`, 'GET', '/integration/status')).body.items[0].stale as boolean;
const callsRow = async () => (await t.admin.query(`select last_read_at, cursor from integration.stream_state where org_id = $1 and stream = 'calls'`, [orgId])).rows[0];
const tasks = async () => (await t.admin.query(`select source_external_id as id, description from core.tasks where org_id = $1 order by 1`, [orgId])).rows;

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
});
beforeEach(async () => {
  if (!url) return;
  orgId = await seedOrg(t, `Тест сохранности звонков ${++orgs}`, `admin${orgs}`);
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await t.admin.query(`insert into core.services (org_id, title, delivery_mode, is_default) values ($1, 'Диспетчерская', 'via_master', true)`, [orgId]);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('звонки не доходят — люди это видят', () => {
  it('агент на связи, а звонков нет дольше 15 минут: подключение считается остановившимся', async () => {
    await beat();
    await push('calls', { items: [call('1')] });
    expect(await stale()).toBe(false);
    await t.admin.query(`update integration.stream_state set last_read_at = now() - interval '16 minutes' where org_id = $1 and stream = 'calls'`, [orgId]);
    await beat();
    expect(await stale()).toBe(true);
    // Никто не звонил, но агент прочитал и прислал пустую пачку — всё в порядке.
    await push('calls', { items: [] });
    expect(await stale()).toBe(false);
  });

  it('часы агента спешат: чтение «из будущего» не прячет остановку и не запрещает потом исправить звонок', async () => {
    await push('calls', { readAt: minutes(180), cursor: '7', items: [call('1')] });
    const row = await callsRow();
    expect(row.cursor).toBe('7');
    expect(Date.parse(row.last_read_at)).toBeLessThanOrEqual(Date.now());
    const fixed = await push('calls', { cursor: '8', items: [call('1', { text: 'Течёт в подвале, пахнет газом' })] });
    expect(fixed.body).toMatchObject({ updated: 1 });
    expect((await tasks())[0].description).toContain('пахнет газом');
  });

  it('часы сервера спешили, их поправили назад: исправления доходят, а остановка звонков видна', async () => {
    const houses = (street: string, extra: object = {}) =>
      push('houses', { items: [{ externalId: 'д1', address: { text: `ул. ${street}, 1` }, active: true }], ...extra });
    await push('calls', { cursor: '7', items: [call('1')] });
    await houses('Прежняя', { full: true, fullEnd: true, cursor: 'ночь 1' });
    await t.admin.query(`update integration.calls set read_at = now() + interval '5 hours' where org_id = $1`, [orgId]);
    await t.admin.query(`update integration.houses set read_at = now() + interval '5 hours' where org_id = $1`, [orgId]);
    await t.admin.query(`update integration.stream_state set last_read_at = now() + interval '5 hours' where org_id = $1`, [orgId]);
    const fixed = await push('calls', { cursor: '8', items: [call('1', { text: 'Течёт в подвале, пахнет газом' })] });
    expect(fixed.body).toMatchObject({ updated: 1 });
    expect(Date.parse((await callsRow()).last_read_at)).toBeLessThanOrEqual(Date.now());
    expect((await houses('Новая')).body).toMatchObject({ updated: 1 });
  });

  it('часы сервера спешили: дом, которого в новом полном списке нет, всё равно снимается', async () => {
    const house = (id: string) => ({ externalId: id, address: { text: `ул. Выдуманная, ${id}` }, active: true });
    await push('houses', { full: true, fullEnd: true, cursor: 'ночь 1', items: [house('1'), house('2')] });
    await t.admin.query(`update integration.houses set read_at = now() + interval '5 hours' where org_id = $1`, [orgId]);
    expect((await push('houses', { full: true, fullEnd: true, cursor: 'ночь 2', items: [house('1')] })).body.deactivated).toBe(1);
  });

  it('часы агента спешат, полный список идёт частями: первую часть вторая не снимает', async () => {
    const house = (id: string) => ({ externalId: id, address: { text: `ул. Выдуманная, ${id}` }, active: true });
    const readAt = minutes(60);
    await push('houses', { readAt, full: true, items: [house('1')] });
    expect((await push('houses', { readAt, full: true, fullEnd: true, items: [house('2')] })).body.deactivated).toBe(0);
  });
});

describe.skipIf(!url)('ядро не может принять звонок', () => {
  it('нет службы по умолчанию: пачку не принимаем целиком, агент пришлёт её снова', async () => {
    await t.admin.query(`update core.services set is_default = false where org_id = $1`, [orgId]);
    const batch = { cursor: '5', items: [call('1'), call('2')] };
    expect(await push('calls', batch)).toMatchObject({ status: 409, body: { code: 'no_default_service' } });
    expect(await callsRow()).toBeUndefined();
    await t.admin.query(`update core.services set is_default = true where org_id = $1`, [orgId]);
    expect((await push('calls', batch)).body).toMatchObject({ created: 2, rejected: [] });
  });

  it('взаимная блокировка в базе — не вина звонка: пачка отменяется целиком и со второго раза доходит', async () => {
    await t.admin.query(`create function pg_temp_deadlock() returns trigger language plpgsql as $$ begin raise exception 'занято' using errcode = '40P01'; end $$`);
    await t.admin.query(`create trigger test_deadlock before insert on integration.calls for each row when (new.external_id = 'занято') execute function pg_temp_deadlock()`);
    const batch = { cursor: '5', items: [call('1'), call('занято')] };
    try {
      expect((await push('calls', batch)).status).toBe(500);
      expect([await tasks(), await callsRow()]).toEqual([[], undefined]);
    } finally {
      await t.admin.query('drop function pg_temp_deadlock cascade');
    }
    expect((await push('calls', batch)).body).toMatchObject({ created: 2, rejected: [] });
  });

  it('негодную запись отклоняем, соседние принимаем, а номер отклонённой остаётся в журнале', async () => {
    const r = await push('calls', { items: [call('плохой', { state: 'нет такого' }), call('2')] });
    expect(r.body).toMatchObject({ created: 1, rejected: [{ externalId: 'плохой' }] });
    const { rows } = await t.admin.query(`select details from audit.journal where org_id = $1 and action = 'integration.calls_rejected'`, [orgId]);
    expect(rows).toEqual([{ details: { connector: 'accounting', items: 1, externalIds: ['плохой'] } }]);
  });
});

describe.skipIf(!url)('большая пачка записывается частями: тревога не ждёт её конца', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => call(`з${i + 1}`));
  /** Пока нужный звонок пишется, база делает action. */
  const at = async (externalId: string, action: string) => {
    await t.admin.query(`create function test_at_call() returns trigger language plpgsql as $$ begin ${action}; return new; end $$`);
    await t.admin.query(`create trigger test_at_call before insert on integration.calls for each row when (new.external_id = '${externalId}') execute function test_at_call()`);
  };
  const stop = () => t.admin.query('drop function test_at_call cascade');

  it('[6-6] пачка ещё идёт, а принятые звонки уже видны диспетчеру и проверке сигналов', async () => {
    await at('з30', 'perform pg_advisory_xact_lock(4825)');
    const hold = await t.admin.connect();
    try {
      await hold.query('select pg_advisory_lock(4825)');
      const going = push('calls', { cursor: '5', items: many(40) });
      await expect.poll(async () => (await tasks()).length, { timeout: 10_000 }).toBe(25);
      expect(await callsRow()).toBeUndefined();
      await hold.query('select pg_advisory_unlock(4825)');
      expect((await going).body).toMatchObject({ received: 40, created: 40, rejected: [] });
      expect(await callsRow()).toMatchObject({ cursor: '5' });
    } finally {
      hold.release(true);
      await stop();
    }
  });

  it('[6-6] оборвалось посередине: место чтения прежнее, агент присылает пачку снова — ни потерь, ни повторов', async () => {
    const batch = { cursor: '5', items: many(60) };
    await at('з55', `raise exception 'занято' using errcode = '40P01'`);
    try {
      expect((await push('calls', batch)).status).toBe(500);
    } finally {
      await stop();
    }
    expect(await tasks()).toHaveLength(50);
    expect(await callsRow()).toBeUndefined();
    expect((await push('calls', batch)).body).toMatchObject({ received: 60, created: 10, unchanged: 50, rejected: [] });
    expect(await tasks()).toHaveLength(60);
    expect(await callsRow()).toMatchObject({ cursor: '5' });
  });

  it('[6-6] негодная запись без номера во второй части названа по месту во всей пачке', async () => {
    const items: object[] = many(40);
    items[32] = { state: 'open' };
    const { body } = await push('calls', { items });
    expect(body).toMatchObject({ created: 39, rejected: [{ externalId: '#32' }] });
  });
});
