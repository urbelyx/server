import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let token: string;
let orgId: string;
const ids: Record<string, string> = {};
const eng = (method: string, path: string, body?: unknown) => t.api.call('engineer', method, path, body);
let readMin = 500;
const readAt = () => new Date(Date.now() - readMin-- * 60_000).toISOString();
const push = (path: string, body: object) => t.api.raw('POST', path, { connector: 'cloud', readAt: readAt(), ...body }, token);
const meter = (externalId: string, label: string) => ({ externalId, label, resource: 'heat', modelCode: 'vkt7', serial: `S${externalId}`, active: true });
const common = (heat: number) => ({ heatGcal: heat, mass1T: 10, mass2T: 9.5, t1C: 70, t2C: 45, hoursOk: 24, hoursFault: 0, faultCodes: [] });
const day = (m: string, d: string, heat = 1.5, extra: object = {}) =>
  ({ meterExternalId: m, day: d, system: 1, complete: true, common: common(heat), raw: { Q: heat }, ...extra });
const dates = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `2026-12-${String(from + i).padStart(2, '0')}`);
const meterId = async (ext: string) =>
  (await t.admin.query(`select id from metering.meters where org_id = $1 and external_id = $2`, [orgId, ext])).rows[0].id as string;

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест учёта');
  token = (await issueAgentKey(t.appPool, orgId, 'подключение учёта')).token;
  await t.api.call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'via_master', isDefault: true });
  const e = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Инженер', roles: ['engineer'], memberships: [] })).body.id;
  await t.api.enroll('admin', e, 'engineer');
  const houses = ['ул. Выдуманная, 1', 'ул. Выдуманная, 2', 'ул. Придуманная, 7/1']
    .map((text, i) => ({ externalId: `h${i}`, address: { text }, active: true }));
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: readAt(), items: houses }, token);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('приборы и привязка к дому', () => {
  it('приём приборов: новые, повтор без изменений, полный список гасит пропавший', async () => {
    const list = [meter('m1', 'Выдуманная, 1 (ввод 1)'), meter('m2', 'Выдуманная, 2'), meter('m3', 'Придуманная, 7/1 п.'), meter('m9', 'Тест стенд')];
    expect((await push('/integration/meters', { items: list })).body).toMatchObject({ created: 4, rejected: [] });
    expect((await push('/integration/meters', { items: list })).body).toMatchObject({ unchanged: 4 });
    const full = await push('/integration/meters', { items: list.slice(0, 3), full: true, fullEnd: true, cursor: 'f1' });
    expect(full.body.deactivated).toBe(1);
  });

  it('подсказки дома по подписи прибора; связь ставит человек', async () => {
    const s = (await eng('GET', '/metering/link-suggestions')).body;
    expect(s.items.map((i: { label: string }) => i.label).sort()).toEqual(['Выдуманная, 1 (ввод 1)', 'Выдуманная, 2', 'Придуманная, 7/1 п.']);
    expect(s.items.find((i: { label: string }) => i.label.endsWith('п.')).note).toContain('«п.»');
    for (const i of s.items) {
      const r = await eng('PUT', `/metering/meters/${i.meterId}/link`, { houseId: i.houseId, input: i.input, from: '2026-01-01' });
      expect(r.status).toBe(200);
      ids[i.label] = i.houseId;
    }
    expect((await eng('GET', '/metering/link-suggestions')).body.items).toEqual([]);
    const m1 = await meterId('m1');
    expect((await eng('PUT', `/metering/meters/${m1}/link`, { houseId: ids['Выдуманная, 2'], input: 'heating', from: '2026-01-01' })).status).toBe(409);
    const moved = await eng('PUT', `/metering/meters/${m1}/link`, { houseId: ids['Выдуманная, 2'], input: 'heating', from: '2026-06-01' });
    expect(moved.body.links).toHaveLength(2);
    expect(moved.body.links[1]).toMatchObject({ to: '2026-05-31' });
    await eng('PUT', `/metering/meters/${m1}/link`, { houseId: ids['Выдуманная, 1 (ввод 1)'], input: 'heating', from: '2026-07-01' });
    const house = (await eng('GET', `/metering/meters?houseId=${ids['Выдуманная, 2']}`)).body.items;
    expect(house.map((m: { externalId: string }) => m.externalId)).toEqual(['m2']);
  });

  it('диспетчеру без права учёта приборы не видны', async () => {
    expect((await t.api.call('admin', 'GET', '/metering/meters')).status).toBe(403);
  });
});

describe.skipIf(!url)('сутки, решения инженера и сбои', () => {
  it('сутки: неизвестный прибор отклонён, повтор с другими значениями уходит в историю', async () => {
    const items = [...dates(1, 14).map((d) => day('m1', d)), ...dates(1, 14).map((d) => day('m2', d)),
      ...dates(1, 9).map((d) => day('m3', d)), day('nope', '2026-12-01')];
    const checked = ['m1', 'm2', 'm3'].map((m) => ({ meterExternalId: m, from: '2026-12-01', to: '2026-12-14' }));
    const r = await push('/integration/meter-days', { items, checked });
    expect(r.body).toMatchObject({ created: 37, rejected: [{ externalId: 'nope:2026-12-01:1', code: 'unknown_meter' }] });
    const again = await push('/integration/meter-days', { items: [day('m1', '2026-12-01', 1.7)], checked: [] });
    expect(again.body).toMatchObject({ updated: 1 });
  });

  it('прибор молчит 5 суток — одно событие и одна тихая задача на выезд по дому', async () => {
    const { items } = (await eng('GET', '/metering/outages?open=true')).body;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'single', startedDay: '2026-12-10', missingDays: 5, houseId: ids['Придуманная, 7/1 п.'] });
    const task = (await t.admin.query(`select * from core.tasks where id = $1`, [items[0].taskId])).rows[0];
    expect(task).toMatchObject({ source_kind: 'meter', quiet: true, needs_attention: true, attention_reason: 'meter_outage', assignee_id: null });
    expect(task.house_id).toBe(ids['Придуманная, 7/1 п.']);
    await push('/integration/meter-days', { items: [], checked: [{ meterExternalId: 'm3', from: '2026-12-01', to: '2026-12-15' }] });
    const again = (await eng('GET', '/metering/outages?open=true')).body.items;
    expect(again).toHaveLength(1);
    expect(again[0].missingDays).toBe(6);
  });

  it('сутки за период: пропуски внутри окна, решение инженера не меняет исходное', async () => {
    const m3 = await meterId('m3');
    const list = (await eng('GET', `/metering/meters/${m3}/days?from=2026-12-08&to=2026-12-20`)).body.items;
    expect(list.map((d: { status: string }) => d.status)).toEqual(['ok', 'ok', ...Array(6).fill('missing')]);
    const r = await eng('POST', `/metering/days/${list[0].id}/decision`, { action: 'exclude', reason: 'Наработка больше суток' });
    expect(r.body).toMatchObject({ status: 'excluded', common: { heatGcal: 1.5 }, decision: { action: 'exclude' } });
    expect((await eng('POST', `/metering/days/${list[0].id}/decision`, { action: 'correct', reason: 'x' })).status).toBe(400);
  });

  it('пришли сутки — событие закрыто; молчат многие — общее событие без задач', async () => {
    await push('/integration/meter-days', { items: dates(10, 15).map((d) => day('m3', d)), checked: [] });
    expect((await eng('GET', '/metering/outages?open=true')).body.items).toEqual([]);
    const checked = ['m1', 'm2', 'm3'].map((m) => ({ meterExternalId: m, from: '2026-12-01', to: '2026-12-25' }));
    await push('/integration/meter-days', { items: [], checked });
    const open = (await eng('GET', '/metering/outages?open=true')).body.items;
    expect(open).toEqual([expect.objectContaining({ kind: 'mass', meters: 3, taskId: null })]);
    const { rows } = await t.admin.query(`select count(*)::int as n from core.tasks where org_id = $1 and source_kind = 'meter'`, [orgId]);
    expect(rows[0].n).toBe(1);
  });
});
