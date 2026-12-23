import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Долги для директора: должник — долг > 0 и просрочка ≥ 1 месяца; переплата отдельно; без личных данных.
let t: TestDb;
let token: string;
const ids: Record<string, string> = {};
const meta = { connector: 'accounting', readAt: '2026-12-10T08:00:00Z' };
const push = (path: string, body: object) => t.api.raw('POST', path, { ...meta, ...body }, token);
const dir = (path: string) => t.api.call('dir', 'GET', path);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  const orgId = await seedOrg(t, 'Тест долгов');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.zheu = (await t.api.call('admin', 'POST', '/services', { title: 'ЖЭУ-1', deliveryMode: 'manual' })).body.id;
  ids.dir = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Директор', roles: ['director'] })).body.id;
  ids.disp = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', ids.dir, 'dir');
  await t.api.enroll('admin', ids.disp, 'disp');
  await push('/integration/houses', { items: [
    { externalId: 'h1', address: { text: 'ул. Выдуманная, 1' }, active: true },
    { externalId: 'h2', address: { text: 'ул. Придуманная, 2' }, active: true },
  ] });
  const acc = (id: string, house: string) => ({ externalId: id, number: `00${id}`, houseExternalId: house, premise: '1', active: true });
  await push('/integration/accounts', { items: [acc('a1', 'h1'), acc('a2', 'h1'), acc('a3', 'h1'), acc('a4', 'h2'), acc('a5', 'h2'), acc('a6', 'h9')] });
  const { rows } = await t.admin.query(`select external_id, house_id from core.house_links where org_id = $1 order by 1`, [orgId]);
  ids.h1 = rows[0].house_id;
  ids.h2 = rows[1].house_id;
  await t.api.call('admin', 'PUT', '/houses/services', { items: [{ houseId: ids.h1, serviceId: ids.zheu }] });
  await push('/integration/debt-snapshots', { cursor: 's1', fullEnd: true, period: '2026-12', complete: true, items: [
    { accountExternalId: 'a1', amount: '1000.50', overdueMonths: 14 },
    { accountExternalId: 'a2', amount: '200', overdueMonths: 0 },
    { accountExternalId: 'a3', amount: '-300', overdueMonths: 0 },
    { accountExternalId: 'a4', amount: '500', overdueMonths: 2 },
    { accountExternalId: 'a5', amount: '50', overdueMonths: 1 },
    { accountExternalId: 'a6', amount: '70', overdueMonths: 4 },
  ] });
});
afterAll(async () => t?.close());

/** Ответ без UUID: случайные цифры в них похожи на номера счетов. */
const withoutIds = (v: unknown) => JSON.stringify(v).replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '');

describe.skipIf(!url)('сводка долгов', () => {
  it('должники без текущего месяца, переплата отдельно, по месяцам и участкам', async () => {
    const r = await dir('/debts/summary');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      period: '2026-12', minMonths: 1,
      debtors: { accounts: 4, amount: 1620.5 }, allDebt: { accounts: 5, amount: 1820.5 },
      overpaid: { accounts: 1, amount: 300 }, withoutHouse: { accounts: 1, amount: 70 },
    });
    expect(r.body.byMonths.map((b: { accounts: number }) => b.accounts)).toEqual([1, 1, 1, 1, 0, 1]);
    expect(r.body.byService).toEqual([
      { serviceId: null, serviceName: null, houses: 1, accounts: 2, amount: 550 },
      { serviceId: ids.zheu, serviceName: 'ЖЭУ-1', houses: 1, accounts: 1, amount: 1000.5 },
    ].sort((a, b) => b.amount - a.amount));
    expect((await dir('/debts/summary?minMonths=0')).body.debtors).toEqual({ accounts: 5, amount: 1820.5 });
  });

  it('диспетчеру долги закрыты', async () => {
    expect((await t.api.call('disp', 'GET', '/debts/summary')).status).toBe(403);
    expect((await t.api.call('disp', 'GET', '/debts/houses')).status).toBe(403);
  });
});

describe.skipIf(!url)('долги по домам', () => {
  it('дома по сумме, без квартир и номеров; отборы по участку, адресу, без участка', async () => {
    const r = await dir('/debts/houses');
    expect(r.body.total).toBe(2);
    expect(r.body.items[0]).toEqual({
      houseId: ids.h1, address: 'ул. Выдуманная, 1', serviceId: ids.zheu, serviceName: 'ЖЭУ-1',
      debtors: 1, amount: 1000.5, maxMonths: 14, longDebtors: 1,
    });
    expect(withoutIds(r.body)).not.toContain('00a1');
    expect((await dir(`/debts/houses?serviceId=${ids.zheu}`)).body.items.map((x: { houseId: string }) => x.houseId)).toEqual([ids.h1]);
    expect((await dir('/debts/houses?noService=true')).body.items.map((x: { houseId: string }) => x.houseId)).toEqual([ids.h2]);
    expect((await dir('/debts/houses?q=придуман')).body.items).toHaveLength(1);
    expect((await dir('/debts/houses?sort=debtors&limit=1')).body).toMatchObject({ total: 2, items: [{ houseId: ids.h2, debtors: 2 }] });
  });
});

describe.skipIf(!url)('должники по квартирам', () => {
  it('квартира, долг и месяцы без номера счёта; отбор по дому, квартире, просрочке', async () => {
    const r = await dir('/debts/premises');
    expect(r.body.total).toBe(4);
    expect(r.body.items[0]).toEqual({
      id: expect.any(String), houseId: ids.h1, address: 'ул. Выдуманная, 1', premise: '1', serviceName: 'ЖЭУ-1',
      amount: 1000.5, months: 14, powerOffSince: null, firstSeenAt: '2026-12-10T08:00:00.000Z',
    });
    expect(r.body.items).toContainEqual(expect.objectContaining({ houseId: null, address: '', amount: 70 }));
    expect(withoutIds(r.body)).not.toMatch(/00a\d/);
    expect((await dir(`/debts/premises?houseId=${ids.h2}`)).body.total).toBe(2);
    expect((await dir('/debts/premises?minMonths=3')).body.total).toBe(2);
    expect((await dir('/debts/premises?q=придуманная кв 1')).body.total).toBe(2);
    expect((await dir('/debts/premises?q=выдуманная кв 7')).body.total).toBe(0);
    expect((await t.api.call('disp', 'GET', '/debts/premises')).status).toBe(403);
  });
});

describe.skipIf(!url)('должники как в старом приложении', () => {
  it('свет отключён, новые за неделю, карточка помещения по постоянному номеру', async () => {
    const before = (await dir('/debts/premises?q=выдуманная кв 1')).body.items[0];
    await push('/integration/accounts', { items: [{ externalId: 'a7', number: '00a7', houseExternalId: 'h2', premise: '7', entrance: '2', floor: '3', active: true }] });
    await t.api.raw('POST', '/integration/debt-snapshots', { connector: 'accounting', readAt: new Date().toISOString(), cursor: 's2', fullEnd: true, period: '2026-12', complete: true, items: [
      { accountExternalId: 'a1', amount: '1100', overdueMonths: 15 },
      { accountExternalId: 'a2', amount: '0', overdueMonths: 0, powerOffSince: '2026-11-01' },
      { accountExternalId: 'a7', amount: '900', overdueMonths: 3 },
    ] }, token);
    const off = (await dir('/debts/premises?power=off')).body;
    expect(off.items.map((x: { powerOffSince: string }) => x.powerOffSince)).toEqual(['2026-11-01']);
    const fresh = (await dir('/debts/premises?newDays=7&power=off')).body.total + (await dir('/debts/premises?newDays=7')).body.total;
    expect(fresh).toBe(2);
    const a1 = (await dir('/debts/premises?q=выдуманная кв 1')).body.items[0];
    expect([a1.id, a1.firstSeenAt]).toEqual([before.id, before.firstSeenAt]);
    const a7 = (await dir('/debts/premises?sort=seen&limit=1')).body.items[0];
    const card = (await dir(`/debts/premises/${a7.id}`)).body;
    expect(card).toMatchObject({ premise: '7', entrance: '2', floor: '3', period: '2026-12', amount: 900, months: 3 });
    expect(withoutIds(card)).not.toContain('00a7');
    expect((await dir('/debts/premises/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await t.api.call('disp', 'GET', `/debts/premises/${a7.id}`)).status).toBe(403);
  });
});
