import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let token: string;
const ids: Record<string, string> = {};
const admin = (m: string, p: string, b?: unknown) => t.api.call('admin', m, p, b);
const disp = (m: string, p: string, b?: unknown) => t.api.call('dispatcher', m, p, b);
const minAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const push = (path: string, items: object[], readAt = minAgo(1)) =>
  t.api.raw('POST', `/integration/${path}`, { connector: 'accounting', readAt, items }, token);
const house = (externalId: string, text: string) => ({ externalId, address: { text }, active: true });
const call = (externalId: string, text: string) => ({
  externalId, receivedAt: minAgo(5), topicCode: 'течь', address: { text }, state: 'transferred',
});

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  const orgId = await seedOrg(t, 'Тест домов');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.svc = (await admin('POST', '/services', { title: 'ЖЭУ', deliveryMode: 'via_master', isDefault: true })).body.id;
  ids.leak = (await admin('POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 60 })).body.id;
  await admin('PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'течь', workTypeId: ids.leak }] });
  const d = (await admin('POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'], memberships: [] })).body.id;
  await t.api.enroll('admin', d, 'dispatcher');
  await push('houses', [
    house('h7', 'г. Примерный, ул. Лесная, д. 7'), house('h7a', 'г. Примерный, ул. Лесная, д. 7а'),
    house('h9', 'г. Примерный, ул. Садовая, д. 9'), house('h9b', 'с. Другое, ул. Садовая, д. 9'),
  ], minAgo(60));
});
afterAll(async () => t?.close());

describe.skipIf(!url)('справочник домов', () => {
  it('поиск по словам адреса', async () => {
    const r = await disp('GET', '/houses?q=лесн 7');
    expect(r.status).toBe(200);
    expect(r.body.items.map((h: { addressText: string }) => h.addressText)).toHaveLength(2);
    expect((await t.api.raw('GET', '/houses', undefined, token)).status).toBe(403);
  });

  it('звонок без ссылки на дом: дом определяется по тексту, квартира не мешает', async () => {
    await push('calls', [call('c1', 'Лесная 7, кв 3'), call('c2', 'ул.Лесная, д.7 А'), call('c3', 'Садовая 9')]);
    const houseOf = async (ext: string) => {
      const { rows } = await t.admin.query(
        `select t.address->>'houseId' as h from integration.calls c join core.tasks t on t.id = c.task_id
         where c.external_id = $1 and c.org_id = t.org_id order by t.created_at desc limit 1`, [ext]);
      return rows[0].h as string | null;
    };
    const idOf = async (ext: string) => (await t.admin.query(
      `select id from integration.houses where external_id = $1 order by updated_at desc limit 1`, [ext])).rows[0].id;
    expect(await houseOf('c1')).toBe(await idOf('h7'));
    expect(await houseOf('c2')).toBe(await idOf('h7a'));
    expect(await houseOf('c3')).toBeNull(); // два дома «Садовая 9» в разных местах — без догадок
  });

  it('ручная задача: неверный дом — отказ, без дома — определяется по адресу; три обращения — авария', async () => {
    const bad = { workTypeId: ids.leak, title: 'Течь', address: { text: 'x', houseId: '00000000-0000-4000-8000-000000000000' } };
    expect((await disp('POST', '/tasks', bad)).status).toBe(400);
    const r = await disp('POST', '/tasks', { workTypeId: ids.leak, title: 'Течь', address: { text: 'Лесная д 7' } });
    expect(r.body.address.houseId).toBeTruthy();
    expect(r.body.emergencyGroup).toBeNull();
    const third = await disp('POST', '/tasks', { workTypeId: ids.leak, title: 'Течь', address: { text: 'Лесная, 7, подъезд 1' } });
    expect(third.body.emergencyGroup).toBeTruthy();
  });
});
