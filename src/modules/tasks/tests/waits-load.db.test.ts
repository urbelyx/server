// Подбор исполнителя не считает отложенные заявки текущей загрузкой.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { workersOf } from '../repo/candidates.ts';

const k = new Kit(['w1', 'w2']);
beforeAll(async () => {
  if (!url) return;
  await k.start('Тест загрузка и ожидание');
  for (const w of k.names) await k.shift(w, -1, 10);
}, 60_000);
afterAll(async () => k.t?.close());

describe.skipIf(!url)('загрузка при подборе', () => {
  it('отложил — свободен, продолжил — снова занят', async () => {
    const load = (who: string) => withOrg(k.t.appPool, k.orgId, async (db) => {
      const { rows } = await db.query('select service_id as id from core.service_members where person_id = $1', [k.ids[who]]);
      return (await workersOf(db, rows[0].id, new Date())).find((w) => w.id === k.ids[who])!.load;
    });
    const x = await k.task();
    const [who] = await k.pending(x.id);
    await k.accept(who!, x.id);
    const busy = await load(who!);
    expect(busy).toBeGreaterThan(0);
    const until = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    expect((await k.call(who!, 'POST', `/tasks/${x.id}/wait`, { reason: 'material', until })).status).toBe(200);
    expect(await load(who!)).toBe(0);
    expect((await k.call(who!, 'DELETE', `/tasks/${x.id}/wait`)).status).toBe(200);
    expect(await load(who!)).toBe(busy);
  });
});
