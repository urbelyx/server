// Независимая проверка 28.12.2026: повтор после потерянного ответа и доступ к сохранённому пояснению.
import { it, expect, afterAll, beforeAll } from 'vitest';
import { Kit } from './kit.ts';
let k: Kit, other: string;
beforeAll(async () => {
  k = await Kit.create('Учебная проверка повтора');
  for (const who of ['worker', 'master', 'chief'] as const) await k.person(who, [who], who);
  await k.person('duty', ['dispatcher']);
  other = (await k.call('admin', 'POST', '/services', { title: 'Вторая', deliveryMode: 'manual' })).body.id;
}, 60000);
afterAll(() => k.close());
async function send(who: string, url: string, key: string, payload: object) {
  const token = (await k.t.api.signIn(who)).body.token;
  const r = await k.t.api.app.inject({
    method: 'POST',
    url,
    headers: { authorization: 'Bearer ' + token, 'idempotency-key': key },
    payload,
  });
  return { status: r.statusCode, body: r.json() };
}
const create = () => ({ title: 'Дверь', workTypeId: k.ids.wt2, address: { text: 'Учебная, 5' } });
for (const op of ['transfer', 'cancel'])
  it('ответ потерян, повтор создания и ' + op, async () => {
    const again = () => send('duty', '/tasks', 'beta-create-' + op, create());
    const a = await again(),
      b = await again();
    expect([a.status, b.status, b.body.id]).toEqual([201, 201, a.body.id]);
    const act = () =>
      send('duty', '/tasks/' + a.body.id + '/' + op, 'beta-action-' + op, {
        reason: 'Учебная',
        expectedVersion: a.body.version,
        ...(op === 'transfer' ? { serviceId: other } : {}),
      });
    const x = await act(),
      y = await act();
    expect([x.status, y.status, y.body.version]).toEqual([200, 200, x.body.version]);
    expect((await k.task(a.body.id)).version).toBe(x.body.version);
  });
it('повтор назначения после передачи не должен вернуть пояснение работника', async () => {
  const { id } = (await k.call('duty', 'POST', '/tasks', create())).body;
  const assign = () =>
    send('master', '/tasks/' + id + '/assign', 'beta-master-repeat', { assigneeId: k.ids.worker });
  expect((await k.call('chief', 'POST', '/tasks/' + id + '/assign', { assigneeId: k.ids.worker })).status).toBe(
    200,
  );
  const note = 'Метка Тест-Клён';
  const until = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  expect(
    (await k.call('worker', 'POST', '/tasks/' + id + '/wait', { reason: 'material', until, note })).status,
  ).toBe(200);
  expect((await assign()).body.wait.note).toBe(note);
  expect(
    (await k.call('duty', 'POST', '/tasks/' + id + '/transfer', { serviceId: other, reason: 'Учебная' })).status,
  ).toBe(200);
  expect((await k.call('master', 'GET', '/tasks/' + id)).status).toBe(404);
  const stored = (
    await k.sql("select response from core.operation_keys where org_id=$1 and key='beta-master-repeat'", [k.orgId])
  ).rows[0].response;
  const r = await assign();
  expect(JSON.stringify(r.body).includes(note)).toBe(false);
  expect(JSON.stringify(stored).includes(note)).toBe(false);
});
