import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey, revokeAgent } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let orgId: string;
let agent: { id: string; token: string };
const push = (path: string, body: unknown, token = agent.token) => t.api.raw('POST', path, body, token);
const meta = (extra: object = {}) => ({ connector: 'accounting', readAt: '2026-12-10T08:00:00Z', ...extra });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест приёма');
  agent = await issueAgentKey(t.appPool, orgId, 'агент проверки');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('учётка агента', () => {
  it('ключ агента даёт только приём: сотрудников и задачи не видит', async () => {
    expect(agent.token.startsWith('agt_')).toBe(true);
    expect((await t.api.raw('GET', '/people', undefined, agent.token)).status).toBe(403);
    expect((await t.api.raw('GET', '/tasks', undefined, agent.token)).status).toBe(403);
    expect((await push('/integration/units', { ...meta(), items: [] })).status).toBe(200);
  });

  it('сотрудник без права integration.push принимать не может, чужой ключ не работает', async () => {
    expect((await t.api.call('admin', 'POST', '/integration/units', { ...meta(), items: [] })).status).toBe(403);
    expect((await push('/integration/units', { ...meta(), items: [] }, 'agt_неверный')).status).toBe(401);
  });
});

describe.skipIf(!url)('справочники', () => {
  it('новые, изменённые и неизменные записи считаются отдельно; плохая запись не валит пачку', async () => {
    const units = [{ externalId: 'u1', name: 'ЖЭУ-1', active: true }, { externalId: 'u2', name: 'ЖЭУ-2', active: true }];
    const first = await push('/integration/units', { ...meta(), items: [...units, { externalId: 'u3', active: true }] });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ received: 3, created: 2, updated: 0, unchanged: 0 });
    expect(first.body.rejected).toEqual([expect.objectContaining({ externalId: 'u3', code: 'invalid' })]);
    const again = await push('/integration/units', { ...meta({ readAt: '2026-12-10T09:00:00Z' }), items: [
      units[0], { ...units[1], name: 'ЖЭУ-2 новое' },
    ] });
    expect(again.body).toMatchObject({ created: 0, updated: 1, unchanged: 1, rejected: [] });
  });

  it('пачка, прочитанная раньше принятой, данные не откатывает', async () => {
    const old = await push('/integration/units', { ...meta({ readAt: '2026-12-09T08:00:00Z' }), items: [
      { externalId: 'u2', name: 'ЖЭУ-2 старое', active: true },
    ] });
    expect(old.body).toMatchObject({ updated: 0, unchanged: 1 });
    const { rows } = await t.admin.query(`select name from integration.units where org_id = $1 and external_id = 'u2'`, [orgId]);
    expect(rows[0].name).toBe('ЖЭУ-2 новое');
  });

  it('дом может сослаться на ЖЭУ, которого ещё нет; полный список частями снимает пропавшие', async () => {
    const house = (id: string) => ({ externalId: id, unitExternalId: 'u9', address: { text: `ул. Выдуманная, ${id}` }, active: true });
    await push('/integration/houses', { ...meta(), items: [house('h1'), house('h2'), house('h3')] });
    const full = meta({ readAt: '2026-12-10T10:00:00Z', cursor: 'full-1', full: true });
    const part1 = await push('/integration/houses', { ...full, items: [house('h1')] });
    expect(part1.body.deactivated).toBeUndefined();
    const part2 = await push('/integration/houses', { ...full, fullEnd: true, items: [house('h2')] });
    expect(part2.body.deactivated).toBe(1);
    const { rows } = await t.admin.query(
      `select external_id from integration.houses where org_id = $1 and not active`, [orgId]);
    expect(rows.map((r) => r.external_id)).toEqual(['h3']);
  });

  it('состояние подключения: метки потоков и сигнал агента', async () => {
    const hb = { connector: 'accounting', agentVersion: '0.1.0', sourceReachable: true, queueLength: 0 };
    expect((await push('/integration/heartbeat', hb)).status).toBe(204);
    const state = await t.api.raw('GET', '/integration/state?connector=accounting', undefined, agent.token);
    expect(state.status).toBe(200);
    expect(state.body.lastHeartbeatAt).toBeTruthy();
    const houses = state.body.streams.find((s: { stream: string }) => s.stream === 'houses');
    expect(houses).toMatchObject({ cursor: 'full-1' });
    expect(houses.lastFullAt).toBeTruthy();
  });
});

describe.skipIf(!url)('долги', () => {
  const debts = (period: string, cursor: string, fullEnd: boolean, items: object[]) =>
    push('/integration/debt-snapshots', { ...meta({ cursor, fullEnd }), period, complete: true, items });
  const current = async () => (await t.admin.query(
    `select s.mark, d.account_external_id as acc, d.amount from integration.debt_snapshots s
     join integration.debts d on d.snapshot_id = s.id where s.org_id = $1 and s.status = 'current' order by acc`, [orgId])).rows;

  it('новый снимок месяца действует только после последней части', async () => {
    await debts('2026-11', 's1', true, [{ accountExternalId: 'a1', amount: '100.50' }]);
    await debts('2026-11', 's2', false, [{ accountExternalId: 'a1', amount: '0' }]);
    expect((await current()).map((r) => r.mark)).toEqual(['s1']);
    const last = await debts('2026-11', 's2', true, [{ accountExternalId: 'a2', amount: '-5' }, { accountExternalId: 'a3', amount: 'много' }]);
    expect(last.body).toMatchObject({ created: 1, rejected: [expect.objectContaining({ externalId: 'a3' })] });
    expect(await current()).toEqual([
      { mark: 's2', acc: 'a1', amount: '0.00' },
      { mark: 's2', acc: 'a2', amount: '-5.00' },
    ]);
  });

  it('отозванный ключ агента больше не принимается', async () => {
    expect(await revokeAgent(t.appPool, orgId, agent.id)).toBe(true);
    expect((await push('/integration/units', { ...meta(), items: [] })).status).toBe(401);
  });
});
