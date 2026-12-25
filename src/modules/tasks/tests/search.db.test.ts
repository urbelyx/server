// Поиск заявок на большой базе: тексты всех заявок читаются за запрос один раз, страницы ничего не теряют. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { rowsRead, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { filters, listTasks, Where, type TaskListQuery } from '../repo/list.ts';

const TASKS = 3000;
const FOUND = TASKS / 10;
let t: TestDb;
let orgId = '';
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест поиска');
  const serviceId = (await t.admin.query(`insert into core.services (org_id, title, delivery_mode) values ($1, 'Участок', 'manual') returning id`, [orgId])).rows[0].id;
  // Каждая десятая — про кран и одну и ту же заявку; время и сроки у многих одинаковые, часть открыта и входит в аварию.
  await t.admin.query(`insert into core.tasks (org_id, title, description, address, service_id, status, source_kind, due_at, created_at, emergency_group)
    select $1, 'Заявка', case when g % 10 = 0 then 'Дополнение к заявке №17: течёт КРАН' else 'Другое' end, '{"text":"ул. Выдуманная, 1"}', $2,
      case when g % 40 = 0 then 'new' else 'closed' end, 'call', date_trunc('hour', now()) + g % 7 * interval '1 day',
      date_trunc('hour', now()) - g % 5 * interval '1 day', case when g % 80 = 0 then gen_random_uuid() end
    from generate_series(1, ${TASKS}) g`, [orgId, serviceId]);
  await t.admin.query('analyze core.tasks');
});
afterAll(async () => t?.close());

const FIRST = { scope: { serviceIds: null, assigneeId: null }, limit: 50 };
const find = (q: Partial<TaskListQuery>) => withOrg(t.appPool, orgId, (db) => listTasks(db, { ...FIRST, ...q }));

describe.skipIf(!url)('поиск заявок на большой базе', () => {
  it.each([['телефон', '8 900 000-00-00', 0], ['номер', '2999', 1], ['слова, которых нет', 'кран батарея', 0], ['знак подстановки', '%', 0]])(
    '%s: заявки перечитываются один раз, а не дважды', async (_, q, total) => {
      const w = new Where();
      filters(w, { q });
      await withOrg(t.appPool, orgId, async (db) => {
        const start = await rowsRead(db, 'tasks');
        await db.query(`select count(*) from core.tasks ${w.sql}`, w.values);
        const once = await rowsRead(db, 'tasks') - start;
        const r = await listTasks(db, { ...FIRST, q });
        expect(r.total).toBe(total);
        expect(r.items).toHaveLength(total);
        expect(once).toBeGreaterThanOrEqual(TASKS);
        expect(await rowsRead(db, 'tasks') - start - once).toBeLessThan(once + 100);
      });
    });

  it('по номеру находятся и сама заявка, и те, где о ней написано; слова — в любом порядке и любым регистром', async () => {
    expect((await find({ q: '№17' })).total).toBe(FOUND + 1);
    const r = await find({ q: 'кран ТЕЧЁТ' });
    expect(r.total).toBe(FOUND);
    expect(r.items).toHaveLength(50);
  });

  it.each([
    ['created', 'created_at desc, id desc'],
    ['due', `(case when emergency_group is not null and status = 'new' then 0 else 1 end), due_at, id`],
  ] as const)('порядок %s: по страницам приходит каждая найденная заявка, один раз и на своём месте', async (sort, by) => {
    const want = (await t.admin.query(`select id from core.tasks where org_id = $1 and description like 'Доп%' order by ${by}`, [orgId])).rows.map((x) => x.id);
    const got: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await find({ q: 'кран', sort, limit: 37, cursor });
      expect(page.total).toBe(FOUND);
      got.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && got.length <= FOUND);
    expect(got).toEqual(want);
  });
});
