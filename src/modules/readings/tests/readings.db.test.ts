// Показания жителей из бота и файл показаний на настоящей базе и выдуманных данных. В учётную систему ничего не пишем.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let bot: string;
let agent: string;
let n = 0;
let orgId: string;
const ids: Record<string, string> = {};
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const dir = (method: string, path: string, body?: unknown) => t.api.call('dir', method, path, body);
const ev = (user: string, extra: object) => ({
  eventId: `r${++n}`, channel: 'max', kind: 'message', chat: { id: `chat-${user}`, kind: 'dialog' }, sender: { id: user, name: `Житель ${user}` },
  sentAt: new Date().toISOString(), ...extra,
});
const send = (user: string, extra: object) => t.api.raw('POST', '/channel/events', ev(user, extra), bot);
const button = (user: string, b: string) => send(user, { kind: 'button', button: b });
const say = (user: string, text: string) => send(user, { text });
const push = (path: string, body: object) => t.api.raw('POST', path, { connector: 'accounting', readAt: '2026-12-10T08:00:00Z', ...body }, agent);

async function replies(): Promise<{ text: string; buttons: { text: string; action: string | null }[][] }[]> {
  await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [orgId]);
  const out = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  for (const m of out.body.items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return out.body.items.length > 0 ? [...out.body.items, ...(await replies())] : [];
}
const last = async () => (await replies()).at(-1)!;
const meterButton = async (user: string, label: RegExp) => {
  await button(user, 'acc:rd');
  const r = await last();
  return r.buttons.flat().find((b) => label.test(b.text))!.action!;
};
const soon = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест показаний');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.dir = (await admin('POST', '/people', { name: 'Тест Директор', roles: ['director'] })).body.id;
  ids.disp = (await admin('POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', ids.dir, 'dir');
  await t.api.enroll('admin', ids.disp, 'disp');
  await push('/integration/houses', { items: [{ externalId: 'h1', address: { text: 'ул. Выдуманная, 15' }, active: true }] });
  await push('/integration/accounts', { items: [{ externalId: 'a1', number: '900001', houseExternalId: 'h1', premise: '7', active: true }] });
  await push('/integration/receipt-snapshots', { cursor: 'r1', fullEnd: true, period: '2026-11', complete: true, items: [{ accountExternalId: 'a1', charged: '900', toPay: '700.50' }] });
  await push('/integration/contacts', { full: true, fullEnd: true, cursor: 'c1', items: [{ accountExternalId: 'a1', payerName: 'Тестов Т. Т.', phones: [{ number: '79000000001', kind: 'mobile' }] }] });
  await push('/integration/meters', { full: true, fullEnd: true, cursor: 'm1', items: [
    { externalId: '5001', accountExternalId: 'a1', service: 'Х/вода', serialNumber: 'X1', digits: 5, tariffs: 1, nextVerificationOn: soon(300), active: true },
    { externalId: '5002', accountExternalId: 'a1', service: 'Г/вода', serialNumber: 'G1', digits: 5, tariffs: 1, nextVerificationOn: soon(300), active: true },
    { externalId: '5003', accountExternalId: 'a1', service: 'Эл.энергия', serialNumber: 'E1', digits: 6, tariffs: 2, active: true },
  ] });
  await push('/integration/readings', { cursor: 'p1', items: [
    ...['2026-08-20', '2026-09-20', '2026-10-20', '2026-11-20'].map((d, i) => ({ externalId: `x${i}`, meterExternalId: '5001', accountExternalId: 'a1', readOn: d, value: String(80 + i * 5 + 5), consumption: '5' })),
  ] });
  // Житель u1 привязал счёт по телефону (как в тесте счёта в боте).
  await admin('PATCH', '/settings', { residentAccounts: true });
  await send('u1', { contact: { phone: '+79000000001', verified: true } });
  await replies();
  await button('u1', 'acc:start');
  await replies();
  await say('u1', '900001');
  await replies();
  await say('u1', '700,50');
  await replies();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('показания жителей', () => {
  it('без галочки файла показаний кнопки нет, «acc:rd» — просто меню', async () => {
    await button('u1', 'acc');
    expect(JSON.stringify(await last())).not.toContain('Передать показания');
    await button('u1', 'acc:rd');
    expect((await last()).text).toContain('Здесь можно оставить заявку');
  });

  it('с галочкой: обычное принято, меньше прошлого — нет, без прошлого — к сотруднику, многотарифный — нет', async () => {
    await admin('PATCH', '/settings', { readingsExport: true });
    await button('u1', 'acc');
    expect(JSON.stringify(await last())).toContain('Передать показания');
    await button('u1', await meterButton('u1', /Х\/вода/));
    await last();
    await say('u1', '99,5');
    expect((await last()).text).toContain('меньше прошлого (100 от 20.11.2026)');
    await say('u1', '104,25');
    expect((await last()).text).toContain('Показание 104,25 по счётчику «Х/вода, №X1, кв. 7» записано');
    await button('u1', await meterButton('u1', /Г\/вода/));
    await last();
    await say('u1', '12');
    expect((await last()).text).toContain('сотрудник проверит');
    await button('u1', await meterButton('u1', /Эл/));
    await last();
    await say('u1', '12');
    expect((await last()).text).toContain('многотарифного');
    const rows = (await t.admin.query(`select meter_external_id as m, status, problem from channel.meter_submissions where org_id = $1 order by created_at`, [orgId])).rows;
    expect(rows).toEqual([
      { m: '5001', status: 'rejected', problem: 'less_than_previous' },
      { m: '5001', status: 'accepted', problem: null },
      { m: '5002', status: 'review', problem: 'no_previous' },
      { m: '5003', status: 'rejected', problem: 'multi_tariff' },
    ]);
  });

  it('чужой прибор кнопкой не выбрать; новое показание заменяет прежнее', async () => {
    await button('u2', 'acc:rd:00000000-0000-0000-0000-000000000000');
    expect((await last()).text).not.toContain('Напишите показание');
    await button('u1', await meterButton('u1', /Х\/вода/));
    await last();
    await say('u1', '105');
    await replies();
    const open = (await t.admin.query(`select trim_scale(value)::text as value, status from channel.meter_submissions where org_id = $1 and meter_external_id = '5001' and status in ('accepted', 'replaced') order by created_at`, [orgId])).rows;
    expect(open).toEqual([{ value: '104.25', status: 'replaced' }, { value: '105', status: 'accepted' }]);
  });

});

describe.skipIf(!url)('показания жителей: сотрудник', () => {
  it('права: диспетчер не видит; директор принимает показание на проверке; повтор — 409', async () => {
    expect((await t.api.call('disp', 'GET', '/meter-submissions')).status).toBe(403);
    const list = await dir('GET', '/meter-submissions?status=review');
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ accountNumber: '900001', service: 'Г/вода', value: '12', problem: 'no_previous', previousValue: null });
    expect(JSON.stringify(list.body)).not.toMatch(/7900000|Тестов/);
    const id = list.body.items[0].id;
    expect((await dir('POST', `/meter-submissions/${id}/accept`)).body.status).toBe('accepted');
    expect((await dir('POST', `/meter-submissions/${id}/accept`)).status).toBe(409);
  });
});

describe.skipIf(!url)('файл показаний', () => {
  it('выключено — 409; включено — файл из двух приборов, журнал; второй файл до отметки — 409', async () => {
    await admin('PATCH', '/settings', { readingsExport: false });
    expect((await dir('POST', '/readings-exports')).body.code).toBe('readings_export_off');
    await admin('PATCH', '/settings', { readingsExport: true });
    const e = await dir('POST', '/readings-exports');
    expect(e.status).toBe(201);
    expect(e.body).toMatchObject({ status: 'built', rows: 2 });
    expect(e.body.fileName).toMatch(/^X_\d{8}_1\.xml$/);
    expect((await dir('POST', '/readings-exports')).body.code).toBe('export_pending');
    const f = await dir('GET', `/readings-exports/${e.body.id}/file`);
    expect(f.status).toBe(200);
    expect(String(f.headers?.['content-type'])).toContain('application/xml');
    expect(f.body).toContain('<counters row_id="5001" digit="5" comment="" markers="">');
    expect(f.body).toContain('cr_value="105"');
    expect(f.body).toContain('row_id="5002"');
    expect(f.body).not.toContain('5003');
    const j = (await t.admin.query(`select action from audit.journal where org_id = $1 and action like 'readings.%' order by created_at`, [orgId])).rows.map((r) => r.action);
    expect(j).toEqual(['readings.accepted', 'readings.export_built', 'readings.export_downloaded']);
    ids.e1 = e.body.id;
  });

  it('отбросить — показания снова готовы; отметка «проверен» — следующий файл', async () => {
    expect((await dir('POST', `/readings-exports/${ids.e1}/discard`, { note: 'на копии не загрузился' })).body).toMatchObject({ status: 'discarded', note: 'на копии не загрузился' });
    expect((await dir('POST', `/readings-exports/${ids.e1}/checked`, {})).status).toBe(409);
    expect((await dir('GET', '/meter-submissions?status=accepted')).body.total).toBe(2);
    const e2 = await dir('POST', '/readings-exports');
    expect(e2.body).toMatchObject({ rows: 2 });
    expect(e2.body.fileName).toMatch(/_2\.xml$/);
    expect((await dir('POST', `/readings-exports/${e2.body.id}/checked`, {})).body).toMatchObject({ status: 'checked', decidedByName: 'Тест Директор' });
    expect((await dir('POST', '/readings-exports')).body.code).toBe('nothing_to_export');
    expect((await dir('GET', '/readings-exports')).body.total).toBe(2);
  });

  it('прибор стал многотарифным до файла — показание снимается с причиной', async () => {
    await button('u1', await meterButton('u1', /Х\/вода/));
    await last();
    await say('u1', '106');
    await replies();
    await push('/integration/meters', { full: true, fullEnd: true, cursor: 'm2', items: [
      { externalId: '5001', accountExternalId: 'a1', service: 'Х/вода', serialNumber: 'X1', digits: 5, tariffs: 2, nextVerificationOn: soon(300), active: true },
    ] });
    expect((await dir('POST', '/readings-exports')).body.code).toBe('nothing_to_export');
    const s = (await t.admin.query(`select status, problem from channel.meter_submissions where org_id = $1 and value = 106`, [orgId])).rows;
    expect(s).toEqual([{ status: 'rejected', problem: 'multi_tariff' }]);
  });
});
