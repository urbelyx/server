// Независимая проверка 28.12.2026: сколько раз зовут о просроченной заявке за трое суток.
import { it, expect } from 'vitest';
import { Kit } from './kit.ts';
it('трое суток, с принятием и без него', async () => {
  const k = await Kit.create('Тест вызовов');
  try {
    for (const who of ['worker', 'master', 'chief'] as const) await k.person(who, [who], who);
    await k.person('duty', ['dispatcher']);
    await k.shift('duty', -60, 6200);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { id } = (
        await k.call('duty', 'POST', '/tasks', {
          workTypeId: k.ids.wt2,
          title: 'Дверь',
          address: { text: 'Учебная, ' + (10 + i) },
        })
      ).body;
      expect(
        (await k.call('chief', 'POST', '/tasks/' + id + '/assign', { assigneeId: k.ids.worker })).status,
      ).toBe(200);
      ids.push(id);
    }
    await k.sql("update core.tasks set due_at=now()+interval '5 minutes' where id=any($1)", [ids]);
    await k.run(15);
    const until = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yekaterinburg' }).format(
      new Date(Date.now() + 4 * 86400000),
    );
    for (const id of ids.slice(2)) {
      const sig = (await k.sql("select id from core.signals where task_id=$1 and kind='overdue'", [id])).rows[0];
      expect((await k.call('chief', 'POST', '/signals/' + sig.id + '/accept', {})).status).toBe(200);
    }
    for (const id of [ids[1], ids[3]])
      expect(
        (await k.call('worker', 'POST', '/tasks/' + id + '/wait', { until, reason: 'material' })).status,
      ).toBe(200);
    const counts = [0, 0, 0, 0];
    for (let m = 30; m <= 4320; m += 15) {
      await k.run(m);
      for (const s of k.sent) {
        const i = ids.indexOf(s.data.taskId!);
        if (i >= 0 && s.data.signalKind === 'overdue') counts[i]! += 1;
      }
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[2]).toBeGreaterThan(0);
    expect([counts[1], counts[3]]).toEqual([0, 0]);
  } finally {
    await k.close();
  }
}, 180000);
