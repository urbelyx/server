// Независимая проверка кандидата в бету 28.12.2026: действия наперегонки с ожиданием, четыре входа опасности, отказ по дню, выходной и больничный.
import { it, expect, beforeAll, afterAll } from 'vitest';
import { botKit, type BotKit } from './bot-kit.ts';
import { runEscalation, runWaits } from '../../tasks/index.ts';
import type { Kit } from './kit.ts';
let b: BotKit,
  k: Kit,
  other: string,
  n = 0;
beforeAll(async () => {
  b = await botKit('Учебная смена');
  k = b.k;
  await k.person('master', ['master'], 'master');
  other = (await k.call('admin', 'POST', '/services', { title: 'Вторая', deliveryMode: 'manual' })).body.id;
}, 60000);
afterAll(() => k.close());
const day = (n: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yekaterinburg' }).format(new Date(Date.now() + 86400000 * n));
const post = (id: string, path: string, body: object, who = 'worker') =>
  k.call(who, 'POST', '/tasks/' + id + '/' + path, body);
async function assign(id: string) {
  if ((await k.task(id)).serviceId !== k.ids.svc)
    expect((await post(id, 'transfer', { serviceId: k.ids.svc, reason: 'Учебная' }, 'duty')).status).toBe(200);
  expect((await post(id, 'assign', { assigneeId: k.ids.worker }, 'chief')).status).toBe(200);
  return id;
}
const given = async () =>
  assign(
    (
      await k.call('duty', 'POST', '/tasks', {
        workTypeId: k.ids.wt2,
        title: 'Дверь',
        address: { text: 'Учебная, ' + ++n },
      })
    ).body.id,
  );
const wait = (id: string, d = 3, note = '', who = 'worker') =>
  post(id, 'wait', { reason: 'material', until: day(d), ...(note ? { note } : {}) }, who);
const gas = 'Пахнет газом на кухне';
async function alarm(id: string) {
  expect(await k.task(id)).toMatchObject({ emergency: true, wait: null });
  await k.run();
  expect(k.sent.some((x) => x.data.taskId === id && x.data.signalKind === 'emergency')).toBe(true);
}
for (const action of ['transfer', 'cancel', 'complete'])
  it(
    'два ожидания + ' + action,
    async () => {
      for (let j = 0; j < 4; j++) {
        const id = await given();
        const r = await Promise.all([
          wait(id),
          wait(id, 4, '', 'master'),
          action === 'complete'
            ? post(id, action, { note: 'Сделано' })
            : post(
                id,
                action,
                { reason: 'Учебная', ...(action === 'transfer' ? { serviceId: other } : {}) },
                'duty',
              ),
        ]);
        expect(r[2].status).toBe(200);
        expect(r.every((x) => x.status < 500)).toBe(true);
        expect((await k.task(id)).wait).toBeNull();
      }
    },
    60000,
  );
for (const mode of ['notes', 'edit', 'wait'])
  it(mode, async () => {
    const id = await given();
    expect((await wait(id)).status).toBe(200);
    const r =
      mode === 'notes'
        ? await post(id, 'notes', { text: gas })
        : mode === 'edit'
          ? await k.call('duty', 'PATCH', '/tasks/' + id, { description: gas })
          : await wait(id, 5, gas, 'master');
    expect(r.status).toBeLessThan(300);
    await alarm(id);
  });
it('MAX дополнение', async () => {
  const who = b.someone();
  await who.text('капает кран, Выдуманная 15 кв 7');
  await who.finish();
  const id = await assign((await who.tasks())[0].id);
  expect((await wait(id)).status).toBe(200);
  await who.add({ text: gas });
  await alarm(id);
});
it('СТЭК правка и повтор', async () => {
  const receivedAt = new Date(Date.now() - 60000).toISOString();
  const send = async (text: string) =>
    expect(
      (
        await k.t.api.raw(
          'POST',
          '/integration/calls',
          {
            connector: 'accounting',
            readAt: new Date().toISOString(),
            items: [
              {
                externalId: 'review',
                receivedAt,
                topicCode: 'ПР',
                text,
                address: { text: 'Учебная, 90' },
                state: 'transferred',
              },
            ],
          },
          b.agent,
        )
      ).status,
    ).toBe(200);
  await send('Дверь');
  const id = await assign(
    (await k.sql("select task_id from integration.calls where org_id=$1 and external_id='review'", [k.orgId]))
      .rows[0].task_id,
  );
  expect((await wait(id)).status).toBe(200);
  await send(gas);
  await alarm(id);
  expect((await k.end(id)).status).toBe(200);
  await send(gas);
  expect((await k.task(id)).emergency).toBe(false);
  await send(gas + '. Снова пахнет газом');
  await alarm(id);
});
it('31 день с опасностью при действующем ожидании', async () => {
  const id = await given();
  expect((await wait(id)).status).toBe(200);
  expect((await wait(id, 31, gas)).status).toBe(200);
  await k.run();
  expect((await k.task(id)).emergency).toBe(true);
});
it('сутки, шаг 15 минут, два одинаковых срока', async () => {
  const a = await given(),
    b = await given();
  await k.shift('duty', 601, 3000);
  await k.sql("update core.tasks set due_at=now()+interval '5 minutes' where id=any($1)", [[a, b]]);
  expect((await wait(b, 2)).status).toBe(200);
  let plain = 0,
    held = 0;
  for (let i = 0; i < 1440; i += 15) {
    await k.run(i);
    for (const s of k.sent)
      if (s.data.signalKind === 'overdue') {
        if (s.data.taskId === a) plain++;
        if (s.data.taskId === b) held++;
      }
  }
  expect(plain).toBeGreaterThan(0);
  expect(held).toBe(0);
  expect((await k.task(b)).dueAt).toBeTruthy();
}, 120000);
it('выходной, работник болеет, затем рабочее время', async () => {
  const id = await given();
  await k.sql(
    "update core.tasks set due_at=now()+interval '5 minutes',created_at=now()-interval '1 hour' where id=$1",
    [id],
  );
  expect((await wait(id, 1)).status).toBe(200);
  await runEscalation(k.t.appPool, new Date());
  expect((await k.task(id)).escalationLevel).toBe(0);
  await k.absent('worker');
  const week = Object.fromEntries(
    'mon tue wed thu fri sat sun'.split(' ').map((x) => [x, { open: true, from: '08:00', to: '17:00' }]),
  );
  await k.setRules((r) => ({
    ...r,
    workHours: { mode: 'schedule', timezone: 'Asia/Yekaterinburg', week, closedDates: [day(1)], openDates: [] },
  }));
  await runWaits(k.t.appPool, new Date(day(1) + 'T09:00:00+05:00'));
  expect(await k.task(id)).toMatchObject({ wait: null, needsAttention: true, attentionReason: 'wait_over' });
  for (const n of [1, 2]) {
    await k.run((Date.parse(day(n) + 'T11:00:00+05:00') - Date.now()) / 60000);
    expect(k.sent.some((x) => x.data.taskId === id && x.data.signalKind === 'overdue')).toBe(n === 2);
  }
}, 60000);
