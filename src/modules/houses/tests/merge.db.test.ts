// Склейка домов на настоящей базе: перенос связей, счетов и задач, ночное чтение не разводит, откат.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { applyMerges, previewMerges, undoMerges } from '../index.ts';

let t: TestDb;
let token: string;
let orgId: string;
let batchId: string;
const ids: Record<string, string> = {};
const minAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const push = (path: string, items: object[], readAt: string, full = false) => t.api.raw('POST', `/integration/${path}`, {
  connector: 'accounting', readAt, items, ...(full ? { full: true, fullEnd: true, fullStartedAt: readAt } : {}),
}, token);
const house = (externalId: string, text: string, number: string, street: string) =>
  ({ externalId, address: { text, street, number }, active: true });
const HOUSES = [
  house('b1', 'Район 3, Буфер, Белова ул, д.14', '14', 'Белова ул'),
  house('b2', 'Район 3, Буфер, Белова ул, д.14 не испол', '14', 'Белова ул'),
  house('b3', 'Район 4 ООО "ИРКЦ", Участок 6, Белова ул, д.14', '14', 'Белова ул'),
  house('a1', 'Баймак, Баймак, АЛИБАЕВА, д.53', '53', 'АЛИБАЕВА'),
  house('a2', 'Баймак, Баймак, АЛИБАЕВА, д.53а', '53', 'АЛИБАЕВА'),
];
const q = async (sql: string, p: unknown[] = []) => (await t.admin.query(sql, p)).rows;
const houseOf = async (ext: string) => (await q(`select house_id from core.house_links where org_id = $1 and external_id = $2`, [orgId, ext]))[0].house_id;
const disp = (m: string, p: string, b?: unknown) => t.api.call('dispatcher', m, p, b);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест склейки домов');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.svc = (await t.api.call('admin', 'POST', '/services', { title: 'ЖЭУ-3', deliveryMode: 'manual', isDefault: true })).body.id;
  ids.leak = (await t.api.call('admin', 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 60 })).body.id;
  const d = (await t.api.call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'], memberships: [] })).body.id;
  await t.api.enroll('admin', d, 'dispatcher');
  await push('houses', HOUSES, minAgo(60), true);
  await push('accounts', ['b1', 'b2', 'b3', 'b3'].map((h, i) => ({ externalId: `acc${i}`, number: `90000${i}`, houseExternalId: h, active: true })), minAgo(60));
  await q(`update core.houses set service_id = $1 where id = $2`, [ids.svc, await houseOf('b3')]);
  for (const k of ['b1', 'b2', 'b3', 'a1', 'a2']) ids[k] = await houseOf(k);
  const r = await disp('POST', '/tasks', { workTypeId: ids.leak, title: 'Течь', address: { text: 'Белова 14', houseId: ids.b1 } });
  ids.task = r.body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('склейка домов', () => {
  it('пробный прогон ничего не пишет: один дом из трёх объектов, 53 и 53а — разные дома', async () => {
    const { groups, summary } = await withOrg(t.appPool, orgId, (db) => previewMerges(db));
    expect(groups.map((g) => g.key)).toEqual(['белова 14']);
    expect(groups[0]!.into.id).toBe(ids.b3);
    expect(summary).toMatchObject({ housesBefore: 5, housesAfter: 3, housesMerged: 2, tasksMoved: 1 });
    expect((await q(`select count(*)::int as n from core.houses where org_id = $1 and merged_into is null`, [orgId]))[0].n).toBe(5);
  });

  it('склейка: связи, счета и задача у главного дома, лишние дома не удалены', async () => {
    const r = await withOrg(t.appPool, orgId, (db) => applyMerges(db, orgId));
    batchId = r.batchId;
    expect(r).toMatchObject({ groups: 1, houses: 2, tasks: 1 });
    for (const k of ['b1', 'b2', 'b3']) expect(await houseOf(k)).toBe(ids.b3);
    expect(await q(`select count(*)::int as n from core.house_links where house_id = $1 and is_primary`, [ids.b3])).toEqual([{ n: 1 }]);
    const merged = await q(`select id, active, merged_into from core.houses where id = any($1) order by id`, [[ids.b1, ids.b2]]);
    expect(merged.every((h) => h.merged_into === ids.b3 && !h.active)).toBe(true);
    expect((await q(`select house_id from core.tasks where id = $1`, [ids.task]))[0].house_id).toBe(ids.b3);
    const search = await disp('GET', '/houses?q=белова 14');
    expect(search.body.items.map((h: { id: string }) => h.id)).toEqual([ids.b3]);
  });

  it('ночное полное чтение не разводит дома обратно и не создаёт новых', async () => {
    expect((await push('houses', HOUSES, minAgo(5), true)).status).toBe(200);
    for (const k of ['b1', 'b2', 'b3']) expect(await houseOf(k)).toBe(ids.b3);
    expect((await q(`select count(*)::int as n from core.houses where org_id = $1`, [orgId]))[0].n).toBe(5);
    expect((await q(`select active from core.houses where id = $1`, [ids.b3]))[0].active).toBe(true);
    expect((await q(`select count(*)::int as n from core.houses where org_id = $1 and merged_into is not null`, [orgId]))[0].n).toBe(2);
  });

  it('задача на прежний номер дома попадает в главный дом', async () => {
    const r = await disp('POST', '/tasks', { workTypeId: ids.leak, title: 'Течь', address: { text: 'Белова 14', houseId: ids.b2 } });
    expect(r.status).toBe(201);
    expect((await q(`select house_id from core.tasks where id = $1`, [r.body.id]))[0].house_id).toBe(ids.b3);
    ids.late = r.body.id;
  });

  it('откат возвращает связи, задачу, активность и участок; новая задача остаётся у главного дома', async () => {
    const r = await withOrg(t.appPool, orgId, (db) => undoMerges(db, orgId, batchId));
    expect(r).toMatchObject({ houses: 2, tasks: 1 });
    for (const k of ['b1', 'b2', 'b3']) expect(await houseOf(k)).toBe(ids[k]);
    expect(await q(`select count(*)::int as n from core.house_links where org_id = $1 and is_primary`, [orgId])).toEqual([{ n: 5 }]);
    expect((await q(`select house_id from core.tasks where id = $1`, [ids.task]))[0].house_id).toBe(ids.b1);
    expect((await q(`select house_id from core.tasks where id = $1`, [ids.late]))[0].house_id).toBe(ids.b3);
    const back = await q(`select active, merged_into from core.houses where id = any($1)`, [[ids.b1, ids.b2]]);
    expect(back.every((h) => h.active && h.merged_into === null)).toBe(true);
    expect((await withOrg(t.appPool, orgId, (db) => previewMerges(db))).summary.housesMerged).toBe(2);
  });
});
