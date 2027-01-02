// По времени вызова телефон узнаёт, что фоновая проверка уже звонила о том же: оно одно и в уведомлении, и в списке сигналов.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест время вызова');
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

describe.skipIf(!url)('время вызова', () => {
  it('совпадает со списком сигналов, у повтора — новое', async () => {
    const task = await k.phoneCall('Пахнет газом', k.ids.wt);
    const seen: string[] = [];
    for (const minute of [0, 6]) {
      k.sent.length = 0;
      await k.run(minute);
      const push = k.sent.find((s) => s.who === 'duty' && s.data.taskId === task)!;
      const mine = (await k.card(task)).recipients.find((r: { personId: string }) => r.personId === k.ids.duty);
      expect(new Date(mine.notifiedAt).getTime()).toBe(Date.parse(push.data.calledAt!));
      seen.push(push.data.calledAt!);
    }
    expect(new Set(seen).size).toBe(2);
  });
});
