// Независимая проверка 28.12.2026: должность сама прав работника не даёт (U105).
import { it, expect } from 'vitest';
import { Kit } from './kit.ts';
it('начальник и дополнительная роль работника у соседей', async () => {
  const k = await Kit.create('Два участка');
  try {
    await k.person('duty', ['dispatcher']);
    const second = (
      await k.call('admin', 'POST', '/services', { title: 'Соседний участок', deliveryMode: 'manual' })
    ).body.id;
    await k.person('local', ['chief'], 'chief', second);
    for (const extra of [false, true]) {
      const who = extra ? 'mixed' : 'only';
      const p = await k.person(who, extra ? ['chief', 'worker'] : ['chief'], 'chief');
      await k.sql(
        "insert into core.service_members (org_id,service_id,person_id,position) values ($1,$2,$3,'worker')",
        [k.orgId, second, p],
      );
      const t = (
        await k.call('duty', 'POST', '/tasks', {
          title: 'Дверь',
          workTypeId: k.ids.wt2,
          address: { text: 'Учебная, 21' },
        })
      ).body;
      const path = '/tasks/' + t.id;
      expect(
        (await k.call('duty', 'POST', path + '/transfer', { serviceId: second, reason: 'Учебная' })).status,
      ).toBe(200);
      expect((await k.call(who, 'GET', path)).status).toBe(404);
      const r = await k.call('local', 'POST', path + '/assign', { assigneeId: p });
      expect(r.status).toBe(extra ? 200 : 409);
      if (extra) {
        expect((await k.call(who, 'POST', path + '/start', {})).status).toBe(200);
        expect((await k.call(who, 'POST', path + '/cancel', { reason: 'Дубль' })).status).toBe(403);
      }
    }
  } finally {
    await k.close();
  }
}, 60000);
