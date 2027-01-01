// Закрытых заявок со временем почти вся таблица: счётчики вкладок и список без общего числа их не перебирают. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { rowsRead, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { countTasks } from '../repo/counts.ts';
import { listTasks, type TaskListQuery } from '../repo/list.ts';

const TASKS = 3000;
const LIVE = TASKS / 100;
const ALL = { serviceIds: null, assigneeId: null };
const ME = '00000000-0000-4000-8000-000000000001';
let t: TestDb;
let orgId = '';
let serviceId = '';
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест счётчиков');
  serviceId = (await t.admin.query(`insert into core.services (org_id, title, delivery_mode) values ($1, 'Участок', 'manual') returning id`, [orgId])).rows[0].id;
  const person = (await t.admin.query('select id from core.people where org_id = $1', [orgId])).rows[0].id;
  await t.admin.query(`update core.people set roles = '{admin,dispatcher}' where id = $1`, [person]);
  // Из каждой сотни живых одна: две трети новых, треть сданных. Остальные закрыты или отменены.
  await t.admin.query(`insert into core.tasks (org_id, title, description, address, service_id, assignee_id, status, source_kind, due_at, created_at)
    select $1, 'Заявка', repeat('текст ', 40), '{"text":"ул. Выдуманная, 1"}', $2, case when g % 300 = 0 then $3::uuid end,
      case when g % 300 = 0 then 'done' when g % 100 = 0 then 'new' when g % 7 = 0 then 'cancelled' else 'closed' end,
      'call', now() + (g % 2 * 2 - 1) * interval '1 day', now() - g * interval '1 minute' from generate_series(1, ${TASKS}) g`, [orgId, serviceId, person]);
  await t.admin.query('analyze core.tasks');
});
afterAll(async () => t?.close());

const list = (q: Partial<TaskListQuery>) => withOrg(t.appPool, orgId, (db) => listTasks(db, { scope: ALL, limit: 20, ...q }));

describe.skipIf(!url)('подсчёт заявок на большой базе', () => {
  it.each([['вся организация', ALL], ['своя служба', null]])('счётчики (%s): закрытые не читаются, числа те же, что у отборов списка', async (_, scope) => {
    await withOrg(t.appPool, orgId, async (db) => {
      const start = await rowsRead(db, 'tasks');
      const c = await countTasks(db, scope ?? { serviceIds: [serviceId], assigneeId: null }, ME);
      expect(await rowsRead(db, 'tasks') - start).toBeLessThan(TASKS / 2);
      expect(c).toMatchObject({ open: LIVE * 2 / 3, new: LIVE * 2 / 3, awaitingConfirm: LIVE / 3, mine: 0, emergency: 0, waiting: 0 });
    });
    const c = await withOrg(t.appPool, orgId, (db) => countTasks(db, ALL, ME));
    expect((await list({ status: ['new'] })).total).toBe(c.new);
    expect((await list({ status: ['done'] })).total).toBe(c.awaitingConfirm);
    expect((await list({ overdue: true })).total).toBe(c.overdue);
  });

  it.each([[undefined, 'created'], [undefined, 'due'], ['выдуманная', 'created']] as const)('total=false (поиск %s, порядок %s): те же страницы, числа нет', async (q, sort) => {
    const full = await list({ status: ['closed', 'cancelled'], q, sort });
    const bare = await list({ status: ['closed', 'cancelled'], q, sort, total: false });
    expect(full.total).toBe(TASKS - LIVE);
    expect(bare).not.toHaveProperty('total');
    expect(bare.items.map((x) => x.id)).toEqual(full.items.map((x) => x.id));
    expect(bare.nextCursor).toBe(full.nextCursor);
  });

  it('через запрос: по умолчанию число есть, с total=false его нет', async () => {
    const get = async (path: string) => (await t.api.call('admin', 'GET', path)) as { status: number; body: { total?: number } };
    expect((await get('/tasks?status=done&limit=1')).body.total).toBe(LIVE / 3);
    const bare = await get('/tasks?status=done&limit=1&total=false');
    expect(bare.status).toBe(200);
    expect(bare.body).not.toHaveProperty('total');
  });
});
