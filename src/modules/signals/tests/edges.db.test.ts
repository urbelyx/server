// Проверки Codex из повторного ревью 28.12, как присланы: новое сообщение и повтор, отмена с опасностью, сообщение без сети.
import { beforeAll, afterAll, it, expect } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';
let k: Kit,
  n = 0,
  other: string;
const gas = 'Пахнет газом на кухне';
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Учебный повтор');
  for (const who of ['worker', 'master', 'chief'] as const) await k.person(who, [who], who);
  await k.person('duty', ['dispatcher']);
  other = (await k.call('admin', 'POST', '/services', { title: 'Соседи', deliveryMode: 'manual' })).body.id;
  await k.person('stranger', ['worker'], 'worker', other);
  await k.shift('duty', -20, 500);
}, 60000);
afterAll(() => k?.close());
const post = (id: string, action: string, body: object = {}, who = 'worker') =>
  k.call(who, 'POST', '/tasks/' + id + '/' + action, body);
async function given() {
  const { id } = (
    await k.call('duty', 'POST', '/tasks', {
      title: 'Дверь',
      workTypeId: k.ids.wt2,
      address: { text: 'Учебная, ' + ++n },
    })
  ).body;
  expect((await post(id, 'assign', { assigneeId: k.ids.worker }, 'chief')).status).toBe(200);
  return id as string;
}
async function failed(id: string, key: string, note = gas) {
  const token = (await k.t.api.signIn('worker')).body.token;
  const r = await k.t.api.app.inject({
    method: 'POST',
    url: '/tasks/' + id + '/complete',
    headers: { authorization: 'Bearer ' + token, 'idempotency-key': key },
    payload: { expectedVersion: 1, note },
  });
  expect(r.statusCode).toBe(409);
  return r.json();
}
async function kinds(id: string) {
  await k.run();
  const c = await k.card(id);
  return c?.state === 'ended' ? [] : (c?.dangers.map((x: { kind: string }) => x.kind) ?? []);
}
it.skipIf(!url)('новое сообщение о газе после снятия только газа', async () => {
  const id = await given();
  expect((await failed(id, 'first-gas-key')).dangerHeard).toBe(true);
  await post(id, 'notes', { text: 'Прорвало трубу, хлещет кипяток' });
  const a = await kinds(id);
  expect(a).toContain('gas');
  expect(a.length).toBeGreaterThan(1);
  expect((await k.end(id, 'resolve', { kinds: ['gas'] })).status).toBe(200);
  const b = await kinds(id);
  expect(b).not.toContain('gas');
  expect(b.length).toBeGreaterThan(0);
  expect((await failed(id, 'second-gas-key')).dangerHeard).toBe(true);
  const c = await kinds(id);
  expect(c).toContain('gas');
});
it.skipIf(!url)('тот же ключ отказа после устранения', async () => {
  const id = await given();
  expect((await failed(id, 'lost-response-key')).dangerHeard).toBe(true);
  expect(await kinds(id)).toContain('gas');
  expect((await k.end(id)).status).toBe(200);
  expect((await k.task(id)).emergency).toBe(false);
  await failed(id, 'lost-response-key');
  expect((await k.task(id)).emergency).toBe(false);
});
for (const action of ['cancel', 'resolve'])
  it.skipIf(!url)(action + ' явная угроза', async () => {
    const id = await given();
    const r = await post(
      id,
      action,
      action === 'cancel' ? { reason: gas } : { kind: 'consultation', note: gas },
      'duty',
    );
    expect(r.status).toBe(409);

    expect((await k.task(id)).emergency).toBe(true);
  });
for (const mode of ['transfer', 'done', 'return'])
  it.skipIf(!url)('сообщение без сети ' + mode, async () => {
    const id = await given();
    if (mode === 'transfer')
      expect((await post(id, 'transfer', { serviceId: other, reason: 'Учебная' }, 'duty')).status).toBe(200);
    else {
      expect((await post(id, 'complete', { note: 'Сделано' })).status).toBe(200);
      if (mode === 'return') expect((await post(id, 'return', { reason: 'Проверить' }, 'chief')).status).toBe(200);
    }
    await post(id, 'notes', { text: gas }, 'stranger');
    expect((await k.task(id)).emergency).toBe(false);
    await post(id, 'notes', { text: gas });

    expect(await kinds(id)).toContain('gas');
    if (mode === 'done') {
      expect((await post(id, 'confirm', {}, 'chief')).status).toBe(409);
      expect((await k.end(id)).status).toBe(200);
      expect((await post(id, 'confirm', {}, 'chief')).status).toBe(200);
    }
  });
it.skipIf(!url)('31 день: один вызов на получателя, одна запись, ожидание снято', async () => {
  const id = await given();
  const send = (d: number, note: string) =>
    post(id, 'wait', {
      reason: 'material',
      until: new Date(Date.now() + 86400000 * d).toISOString().slice(0, 10),
      note,
    });
  expect((await send(3, 'Деталь')).status).toBe(200);
  expect((await send(31, gas)).body).toMatchObject({ wait: null, emergency: true });
  await k.run();
  const alarms = k.sent.filter((x) => x.data.taskId === id && x.data.signalKind === 'emergency').map((x) => x.who);
  expect(alarms.length).toBeGreaterThan(0);
  expect(new Set(alarms).size).toBe(alarms.length);
  await k.run();
  expect(k.sent.filter((x) => x.data.taskId === id && x.data.signalKind === 'emergency')).toHaveLength(0);
  expect(
    (await k.sql('select count(*)::int n from core.task_notes where task_id=$1 and text=$2', [id, gas])).rows[0].n,
  ).toBe(1);
});
it.skipIf(!url)('мастер повторяет старый ответ из копии до обновления', async () => {
  const id = await given();
  const token = (await k.t.api.signIn('master')).body.token;
  const key = 'old-master-key';
  const send = () =>
    k.t.api.app.inject({
      method: 'POST',
      url: '/tasks/' + id + '/assign',
      headers: { authorization: 'Bearer ' + token, 'idempotency-key': key },
      payload: { assigneeId: k.ids.worker },
    });
  const note = 'Учебная метка';
  expect(
    (
      await post(id, 'wait', {
        reason: 'material',
        note,
        until: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
      })
    ).status,
  ).toBe(200);
  const first = await send();
  expect(first.json().wait.note).toBe(note);
  const stored = await k.sql('select response from core.operation_keys where org_id=$1 and key=$2', [
    k.orgId,
    key,
  ]);
  expect(JSON.stringify(stored.rows)).not.toContain(note);
  await k.sql('update core.operation_keys set response=$1 where org_id=$2 and key=$3', [
    JSON.stringify({ ...stored.rows[0].response, wait: first.json().wait }),
    k.orgId,
    key,
  ]);
  expect((await post(id, 'transfer', { serviceId: other, reason: 'Учебная' }, 'duty')).status).toBe(200);
  expect((await k.call('master', 'GET', '/tasks/' + id)).status).toBe(404);
  const replay = await send();
  expect(replay.statusCode).toBe(200);
  expect(replay.body).not.toContain(note);
});
