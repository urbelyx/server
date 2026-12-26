import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { Scene } from '../../../testing/reports.ts';
import { runPushFor, type Sender } from '../index.ts';

let t: TestDb;
let s: Scene;
let orgId = '';
const sent: { token: string; data: Record<string, string> }[] = [];
const sender: Sender = { send: async (m) => (sent.push(m), { ok: true }) };
const run = async () => {
  sent.length = 0;
  await runPushFor(t.appPool, orgId, sender, { warn: () => undefined });
  return sent.map((m) => `${m.token.split('-')[0]}:${m.data.type}`).sort();
};

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест уведомлений об отчётах');
  s = new Scene(t);
  await s.build();
  for (const who of ['w1', 'w2', 'chief', 'chief2']) {
    await s.call(who, 'PUT', '/me/device', { provider: 'fcm', token: `${who}-token-aaaaaaaaaaaaaaaaaaaa` });
  }
});
afterAll(async () => t?.close());

describe.skipIf(!url)('уведомления об отчётах с телефона', () => {
  it('новому исполнителю — сразу (начальнику сообщает сигнал); закрыли — исполнителю «ехать не нужно», автору «принят»; без адреса', async () => {
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world.w2 });
    await run();
    const body = s.input(task);
    await s.send('w1', task.id, body);
    expect(await run()).toEqual(['w2:report_arrived']);
    expect(sent[0]!.data).toMatchObject({ screen: 'report', reportId: body.id });
    expect(JSON.stringify(sent)).not.toMatch(/Отчётная|9990001122|Заменил/);
    await s.act('chief', body.id, 'accept');
    expect(await run()).toEqual(['w1:report_accepted', 'w2:report_closed']);
    expect(await run()).toEqual([]);
  });

  it('другая служба — ответственным прежней (новой сообщает сигнал); отменённая заявка уведомление не глушит; отказ — автору', async () => {
    const task = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${task.id}/transfer`, { serviceId: s.world.s2, reason: 'Не наш дом' });
    await s.call('disp', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Отбой' });
    await run();
    const body = s.input(task);
    await s.send('w1', task.id, body);
    expect(await run()).toEqual(['chief:report_arrived']);
    await s.act('chief2', body.id, 'reject', { reason: 'Не тот дом' });
    expect(await run()).toEqual(['w1:report_rejected']);
    const second = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${second.id}/transfer`, { serviceId: s.world.s2, reason: 'Не наш дом' });
    await run();
    await s.send('w1', second.id, s.input(second));
    expect(await run()).toEqual(['chief:report_arrived']);
  });
});
