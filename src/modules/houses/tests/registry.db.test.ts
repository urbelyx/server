// Реестр домов: повторное чтение без дублей, главная связь, несколько внешних номеров у одного дома.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let token: string;
let orgId: string;
const minAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const push = (connector: string, items: object[], readAt: string, full = false) =>
  t.api.raw('POST', '/integration/houses', {
    connector, readAt, items, ...(full ? { full: true, fullEnd: true, fullStartedAt: readAt } : {}),
  }, token);
const house = (externalId: string, text: string, floors = 5) => ({ externalId, address: { text }, floors, active: true });
const q = async (sql: string, p: unknown[] = []) => (await t.admin.query(sql, [orgId, ...p])).rows;
const count = async (table: string) => Number((await q(`select count(*) as n from ${table} where org_id = $1`))[0].n);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест реестра домов');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('реестр домов', () => {
  it('новый дом копии получает дом Urbelyx с тем же номером и главной связью', async () => {
    const r = await push('accounting', [house('10', 'ул. Ленина, д. 10'), house('12', 'ул. Ленина, д. 12'),
      house('12d', 'ул. Ленина, д. 12')], minAgo(30));
    expect(r.status).toBe(200);
    const same = await q(`select i.id from integration.houses i join core.houses h on h.id = i.id where i.org_id = $1`);
    expect(same).toHaveLength(3);
    expect(await count('core.house_links')).toBe(3);
    // одинаковые адреса не склеиваются
    expect(await count('core.houses')).toBe(3);
  });

  it('повторное чтение: дублей нет, данные обновляются, пропавший дом — неактивен', async () => {
    const before = await q(`select id from core.houses where org_id = $1 order by id`);
    const r = await push('accounting', [house('10', 'ул. Ленина, д. 10', 9), house('12', 'ул. Ленина, д. 12')], minAgo(10), true);
    expect(r.status).toBe(200);
    expect(await q(`select id from core.houses where org_id = $1 order by id`)).toEqual(before);
    expect(await count('core.house_links')).toBe(3);
    const ten = await q(`select h.floors from core.houses h join core.house_links l on l.house_id = h.id
      where h.org_id = $1 and l.external_id = '10'`);
    expect(ten[0].floors).toBe(9);
    const gone = await q(`select h.active from core.houses h join core.house_links l on l.house_id = h.id
      where h.org_id = $1 and l.external_id = '12d'`);
    expect(gone[0].active).toBe(false);
  });

  it('второй внешний номер у того же дома: дом не дублируется, данные берутся только из главной связи', async () => {
    const [ten] = await q(`select house_id from core.house_links where org_id = $1 and connector = 'accounting' and external_id = '10'`);
    await q(`insert into core.house_links (org_id, connector, external_id, house_id) values ($1, 'meters', 'obj-77', $2)`, [ten.house_id]);
    const r = await push('meters', [house('obj-77', 'Ленина 10 (из приборов)', 1)], minAgo(5));
    expect(r.status).toBe(200);
    expect(await count('core.houses')).toBe(3);
    const [h] = await q(`select floors, address->>'text' as text from core.houses where org_id = $1 and id = $2`, [ten.house_id]);
    expect(h).toEqual({ floors: 9, text: 'ул. Ленина, д. 10' });
    const links = await q(`select connector, is_primary from core.house_links where org_id = $1 and house_id = $2 order by connector`, [ten.house_id]);
    expect(links).toEqual([{ connector: 'accounting', is_primary: true }, { connector: 'meters', is_primary: false }]);
  });

  it('один внешний номер — один дом: вторая связь на тот же номер не создаётся', async () => {
    const [h] = await q(`select id from core.houses where org_id = $1 limit 1`);
    await expect(q(`insert into core.house_links (org_id, connector, external_id, house_id) values ($1, 'accounting', '10', $2)`, [h.id]))
      .rejects.toThrow(/house_links_pkey/);
  });
});
