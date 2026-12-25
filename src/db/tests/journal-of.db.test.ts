// План запроса учёткой программы, то есть с правилом строк: журнал о записи читается по указателю, а не целиком. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../testing/db.ts';
import { journalOf } from '../journal-of.ts';
import { createPool, withOrg } from '../pool.ts';

let t: TestDb;
let orgId = '';
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест журнала в запросах');
  // Без записей у организации базе всё равно, где искать; на большом журнале выбор указателя становится настоящим.
  await t.admin.query(`insert into audit.journal (org_id, action, object_type, object_id, details)
    select $1, 'tasks.note', x.kind, gen_random_uuid()::text, '{}' from generate_series(1, 10000), (values ('task'), ('person')) x(kind)`, [orgId]);
  await t.admin.query('analyze audit.journal');
});
afterAll(async () => t?.close());

const ONE = `t.id = '00000000-0000-4000-8000-000000000001'`;
/** По каким столбцам база ищет записи журнала для одной заявки. */
const lookup = (text: string) => withOrg(t.appPool, orgId, async (db) => {
  const { rows } = await db.query<{ 'QUERY PLAN': string }>(`explain ${text}`);
  const plan = rows.map((r) => r['QUERY PLAN'].trim());
  return plan.slice(plan.findIndex((l) => /on journal/.test(l))).find((l) => l.startsWith('Index Cond')) ?? 'весь журнал подряд';
});

describe.skipIf(!url)('журнал в запросах', () => {
  it('номер берётся из самого запроса — указатель работает', async () => {
    expect(await lookup(`select t.id from core.tasks t where ${ONE} and exists (select 1 from ${journalOf('task', 't.id')} j where j.details ? 'hazard')`)).toContain('object_id =');
    expect(await lookup(`select t.id, j.id from core.tasks t cross join lateral ${journalOf('task', 't.id')} j where ${ONE}`)).toContain('object_id =');
  });
  it('без него база читала бы все записи о заявках', async () => {
    const direct = `select t.id from core.tasks t where ${ONE} and exists (select 1 from audit.journal j where j.object_type = 'task' and j.object_id = t.id::text and j.details ? 'hazard')`;
    expect(await lookup(direct)).not.toContain('object_id =');
  });
  it('предварительная сборка запросов выключена', async () => {
    const pool = createPool(url!);
    expect((await pool.query('show jit')).rows).toEqual([{ jit: 'off' }]);
    await pool.end();
  });
});
