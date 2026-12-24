// Страница журнала на большой базе: номер заявки у каждой записи ищется по указателю, все заявки ради этого не читаются. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { rowsRead, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { journalPage } from '../repo/page.ts';

const TASKS = 3000;
let t: TestDb;
let orgId = '';
let serviceId = '';
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест страницы журнала');
  serviceId = (await t.admin.query(`insert into core.services (org_id, title, delivery_mode) values ($1, 'Участок', 'manual') returning id`, [orgId])).rows[0].id;
  await t.admin.query(`with s as (insert into core.tasks (org_id, title, address, service_id, status, source_kind, due_at)
      select $1, 'Старая ' || g, '{"text":"ул. Выдуманная, 1"}', $2, 'closed', 'call', now() from generate_series(1, ${TASKS}) g returning id)
    insert into audit.journal (org_id, action, object_type, object_id, details) select $1, 'tasks.confirm', 'task', id::text, '{}' from s`, [orgId, serviceId]);
  await t.admin.query('analyze core.tasks');
  await t.admin.query('analyze audit.journal');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('страница журнала на большой базе', () => {
  // Заявки своей службы можно прочесть один раз на весь запрос, но не на каждую запись журнала.
  it.each([['вся организация', () => null, 500], ['своя служба', () => [serviceId], 2 * TASKS]])('%s: номера заявок на месте, заявки не перечитываются на каждую запись', async (_, scope, limit) => {
    await withOrg(t.appPool, orgId, async (db) => {
      const before = await rowsRead(db, 'tasks');
      const { items } = await journalPage(db, { limit: 50, serviceIds: scope() });
      expect(items).toHaveLength(50);
      expect(items.every((x) => typeof x.taskNumber === 'number')).toBe(true);
      expect(await rowsRead(db, 'tasks') - before).toBeLessThan(limit);
    });
  });
});
