import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Карточка жителя и дома из копии расчётов. Все данные выдуманные.
let t: TestDb;
let token: string;
let orgId: string;
const ids: Record<string, string> = {};
const meta = { connector: 'accounting', readAt: '2026-12-10T08:00:00Z' };
const push = (path: string, body: object) => t.api.raw('POST', path, { ...meta, ...body }, token);
const as = (who: string, path: string) => t.api.call(who, 'GET', path);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест карточек');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.s1 = (await t.api.call('admin', 'POST', '/services', { title: 'ЖЭУ-1', deliveryMode: 'manual' })).body.id;
  ids.s2 = (await t.api.call('admin', 'POST', '/services', { title: 'ЖЭУ-2', deliveryMode: 'manual' })).body.id;
  ids.disp = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  ids.chief = (await t.api.call('admin', 'POST', '/people', {
    name: 'Тест Начальник', roles: ['chief'], memberships: [{ serviceId: ids.s2, position: 'chief' }],
  })).body.id;
  ids.worker = (await t.api.call('admin', 'POST', '/people', {
    name: 'Тест Работник', roles: ['worker'], memberships: [{ serviceId: ids.s1, position: 'worker' }],
  })).body.id;
  ids.boss = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Директор', roles: ['director'] })).body.id;
  for (const w of ['disp', 'chief', 'worker', 'boss']) await t.api.enroll('admin', ids[w]!, w);
  await push('/integration/houses', { items: [{ externalId: 'h1', address: { text: 'ул. Выдуманная, 1' }, floors: 5, active: true }] });
  await push('/integration/accounts', { items: [
    { externalId: 'a1', number: '900001', houseExternalId: 'h1', premise: '12', active: true },
    { externalId: 'a2', number: '900002', houseExternalId: 'h1', premise: '13', active: true },
  ] });
  ids.h1 = (await t.admin.query(`select house_id from core.house_links where org_id = $1`, [orgId])).rows[0].house_id;
  await t.api.call('admin', 'PUT', '/houses/services', { items: [{ houseId: ids.h1, serviceId: ids.s1 }] });
  ids.a1 = (await t.admin.query(`select id from integration.accounts where org_id = $1 and external_id = 'a1'`, [orgId])).rows[0].id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('приём расчётов', () => {
  it('оплаты, квитанции, приборы, показания, контакты; плохие записи — в отказ', async () => {
    const p = await push('/integration/payments', { cursor: '10', items: [
      { externalId: 'p1', accountExternalId: 'a1', paidOn: '2026-11-05', amount: '1500.00', period: '2026-11', channel: 'Банк' },
      { externalId: 'p2', accountExternalId: 'a1', paidOn: '2026-12-03', amount: '700.10' },
      { externalId: 'p3', accountExternalId: 'a1', paidOn: 'вчера', amount: '1' },
    ] });
    expect(p.status).toBe(200);
    expect(p.body).toMatchObject({ received: 3, created: 2, rejected: [{ externalId: 'p3', code: 'invalid' }] });
    const again = await push('/integration/payments', { cursor: '10', items: [
      { externalId: 'p2', accountExternalId: 'a1', paidOn: '2026-12-03', amount: '700.10' },
    ] });
    expect(again.body).toMatchObject({ unchanged: 1 });

    const r = await push('/integration/receipt-snapshots', { cursor: 'r1', fullEnd: true, period: '2026-11', complete: true, items: [
      { accountExternalId: 'a1', openingBalance: '100', charged: '2100.50', paid: '1500', toPay: '700.50', closingBalance: '700.50' },
      { accountExternalId: 'a2', toPay: '0' },
    ] });
    expect(r.body).toMatchObject({ created: 2 });
    const m = await push('/integration/meters', { full: true, fullEnd: true, cursor: 'm1', items: [
      { externalId: 'm1', accountExternalId: 'a1', service: 'Холодная вода', serialNumber: 'X1', nextVerificationOn: '2020-01-01', active: true },
      { externalId: 'm2', accountExternalId: 'a1', service: 'Горячая вода', nextVerificationOn: '2031-01-01', active: true },
    ] });
    expect(m.body).toMatchObject({ created: 2 });
    const rd = await push('/integration/readings', { cursor: '5', items: [
      { externalId: 'r1', meterExternalId: 'm1', accountExternalId: 'a1', readOn: '2026-10-20', value: '120.5' },
      { externalId: 'r2', meterExternalId: 'm1', accountExternalId: 'a1', readOn: '2026-11-20', value: '125.25', consumption: '4.75' },
    ] });
    expect(rd.body).toMatchObject({ created: 2 });
    const c = await push('/integration/contacts', { full: true, fullEnd: true, cursor: 'c1', items: [
      { accountExternalId: 'a1', payerName: 'Тестов Т. Т.', phones: [{ number: '+79000000001', kind: 'mobile' }, { number: '12345', kind: 'landline' }] },
      { accountExternalId: 'a2', payerName: 'Пробная П. П.', phones: [] },
    ] });
    expect(c.body).toMatchObject({ created: 2 });
    const keys = await t.admin.query(`select phone_keys from integration.contacts where org_id = $1 and account_external_id = 'a1'`, [orgId]);
    expect(keys.rows[0].phone_keys).toEqual(['9000000001']);
    const st = await t.admin.query(`select stream from integration.stream_state where org_id = $1 order by 1`, [orgId]);
    expect(st.rows.map((x) => x.stream)).toEqual(expect.arrayContaining(['payments', 'receipts', 'meters', 'readings', 'contacts']));
  });

  it('пропавший из полного списка контакт снимается, телефоны стираются', async () => {
    const c = await t.api.raw('POST', '/integration/contacts', {
      connector: 'accounting', readAt: '2026-12-11T08:00:00Z', full: true, fullEnd: true, cursor: 'c2',
      items: [{ accountExternalId: 'a1', payerName: 'Тестов Т. Т.', phones: [{ number: '+79000000001', kind: 'mobile' }] }],
    }, token);
    expect(c.body.deactivated).toBe(1);
    const x = await t.admin.query(`select active, payer_name, phone_keys from integration.contacts where org_id = $1 and account_external_id = 'a2'`, [orgId]);
    expect(x.rows[0]).toEqual({ active: false, payer_name: null, phone_keys: [] });
  });
});

describe.skipIf(!url)('карточки', () => {
  it('поиск по номеру и по адресу с квартирой', async () => {
    const byNumber = await as('disp', '/accounts?q=900001');
    expect(byNumber.body).toEqual({ total: 1, items: [{ id: ids.a1, number: '900001', houseId: ids.h1, address: 'ул. Выдуманная, 1', premise: '12', active: true }] });
    expect((await as('disp', '/accounts?q=выдуман кв 13')).body.items.map((x: { number: string }) => x.number)).toEqual(['900002']);
    expect((await as('disp', '/accounts?q=выдуман')).body.total).toBe(2);
  });

  it('карточка жителя: квитанция, оплаты, приборы с последним показанием, журнал без личных данных', async () => {
    const r = await as('boss', `/accounts/${ids.a1}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      number: '900001', premise: '12', serviceName: 'ЖЭУ-1', payerName: 'Тестов Т. Т.', payerDeceased: false,
      phones: [{ number: '+79000000001', kind: 'mobile', actualizedOn: null }],
      receipt: { period: '2026-11', toPay: 700.5, charged: 2100.5 }, debt: null, botLink: null, hidden: [],
    });
    expect(r.body.payments.map((x: { paidOn: string }) => x.paidOn)).toEqual(['2026-12-03', '2026-11-05']);
    expect(r.body.meters).toEqual([
      { id: expect.any(String), service: 'Горячая вода', serialNumber: null, verifiedOn: null, nextVerificationOn: '2031-01-01', overdue: false, tariffs: null, lastReading: null },
      { id: expect.any(String), service: 'Холодная вода', serialNumber: 'X1', verifiedOn: null, nextVerificationOn: '2020-01-01', overdue: true, tariffs: null,
        lastReading: { readOn: '2026-11-20', value: '125.2500' } },
    ]);
    const j = await t.admin.query(`select details from audit.journal where org_id = $1 and action = 'accounts.card_opened'`, [orgId]);
    expect(j.rows).toEqual([{ details: {} }]);
  });

  it('без прав на деньги: ни одной суммы, но «есть долг» и число месяцев видны', async () => {
    await push('/integration/debt-snapshots', { cursor: 'd1', fullEnd: true, period: '2026-12', complete: true, items: [
      { accountExternalId: 'a1', amount: '4321.99', overdueMonths: 3 }, { accountExternalId: 'a2', amount: '99.17', overdueMonths: 0 },
    ] });
    ids.a2 = (await t.admin.query(`select id from integration.accounts where org_id = $1 and external_id = 'a2'`, [orgId])).rows[0].id;
    const card = await as('disp', `/accounts/${ids.a1}`);
    expect(card.body).toMatchObject({
      payerName: 'Тестов Т. Т.', debt: { amount: null, months: 3 }, receipt: null, payments: [], hidden: ['debt', 'charges', 'payments', 'receipts'],
    });
    expect(card.body.meters).toHaveLength(2);
    expect((await as('disp', `/accounts/${ids.a2}`)).body.debt).toBeNull();
    const house = await as('disp', `/houses/${ids.h1}/card`);
    expect(house.body.debtors).toEqual({ accounts: 1, amount: null });
    expect(JSON.stringify([card.body, house.body])).not.toMatch(/4321|99\.17|700\.5|2100|1500|700\.1/);

    const full = await as('boss', `/accounts/${ids.a1}`);
    expect(full.body).toMatchObject({ debt: { amount: 4321.99, months: 3 }, receipt: { toPay: 700.5 }, hidden: [] });
    expect((await as('boss', `/houses/${ids.h1}/card`)).body.debtors).toEqual({ accounts: 1, amount: 4321.99 });
  });
});

describe.skipIf(!url)('карточка дома и охват', () => {
  it('карточка дома без личных данных', async () => {
    const r = await as('disp', `/houses/${ids.h1}/card`);
    expect(r.body).toMatchObject({ id: ids.h1, serviceName: 'ЖЭУ-1', floors: 5, accounts: 2, metersOverdue: 1, openTasks: 0, tasks: [] });
    expect(JSON.stringify(r.body)).not.toContain('Тестов');
  });

  it('начальник чужого участка не видит, работник без права — 403', async () => {
    expect((await as('chief', `/accounts/${ids.a1}`)).status).toBe(404);
    expect((await as('chief', '/accounts?q=900001')).body.total).toBe(0);
    expect((await as('chief', `/houses/${ids.h1}/card`)).status).toBe(404);
    expect((await as('worker', `/accounts/${ids.a1}`)).status).toBe(403);
  });
});
