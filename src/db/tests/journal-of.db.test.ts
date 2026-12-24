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
});
afterAll(async () => t?.close());

/** По каким столбцам база ищет в указателе: в маленькой базе она прочла бы всё подряд, поэтому это запрещено. */
const lookup = (text: string) => withOrg(t.appPool, orgId, async (db) => {
  await db.query('set local enable_seqscan = off');
  const { rows } = await db.query<{ 'QUERY PLAN': string }>(`explain ${text}`);
  const plan = rows.map((r) => r['QUERY PLAN'].trim());
  return plan.slice(plan.findIndex((l) => /on journal/.test(l))).find((l) => l.startsWith('Index Cond')) ?? '';
});

describe.skipIf(!url)('журнал в запросах', () => {
  it('номер берётся из самого запроса — указатель работает', async () => {
    expect(await lookup(`select t.id from core.tasks t where exists (select 1 from ${journalOf('task', 't.id')} j where j.details ? 'hazard')`)).toContain('object_id =');
    expect(await lookup(`select t.id, j.id from core.tasks t cross join lateral ${journalOf('task', 't.id')} j`)).toContain('object_id =');
  });
  it('без него база читала бы все записи о задачах', async () => {
    const direct = `select t.id from core.tasks t where exists (select 1 from audit.journal j where j.object_type = 'task' and j.object_id = t.id::text and j.details ? 'hazard') and t.id = gen_random_uuid()`;
    expect(await lookup(direct)).not.toContain('object_id =');
  });
  it('предварительная сборка запросов выключена', async () => {
    const pool = createPool(url!);
    expect((await pool.query('show jit')).rows).toEqual([{ jit: 'off' }]);
    await pool.end();
  });
});
