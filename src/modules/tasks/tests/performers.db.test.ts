import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runPushFor, type Sender } from '../../push/index.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
let sent: { token: string; data: Record<string, string> }[] = [];
const sender: Sender = { send: async (m) => (sent.push(m), { ok: true }) };
/** Кому и что пришло по последним событиям. */
const pushed = async (type: string) => {
  sent = [];
  await runPushFor(t.appPool, orgId, sender, { warn: () => undefined });
  return sent.filter((s) => s.data.type === type).map((s) => s.token.split('-')[0]).sort();
};

async function person(name: string, roles: string[], serviceId?: string, position?: string) {
  const memberships = serviceId ? [{ serviceId, position }] : [];
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', ids[name]!, name);
  await call(name, 'PUT', '/me/device', { provider: 'fcm', token: `${name}-token-aaaaaaaaaaaaaaaaaaaaaa` });
}
const service = async (title: string, deliveryMode: string) =>
  (await call('admin', 'POST', '/services', { title, deliveryMode })).body.id as string;
const task = async (serviceId: string) =>
  (await call('pdisp', 'POST', '/tasks', { workTypeId: ids.wt, serviceId, title: 'Отопление', address: { text: 'ул. Тайная, 5' } })).body;
const shift = (serviceId: string, personId: string) =>
  call('admin', 'POST', `/services/${serviceId}/duty`, {
    personId, startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: new Date(Date.now() + 3_600_000).toISOString() });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест исполнители');
  ids.svc = await service('ЖЭУ ручная', 'manual');
  ids.duty = await service('ЖЭУ дежурная', 'on_duty');
  ids.empty = await service('ЖЭУ без начальника', 'manual');
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'perf', title: 'Отопление', dueMinutes: 120, serviceId: ids.svc })).body.id;
  await person('pdisp', ['dispatcher']);
  await person('pchief', ['chief'], ids.svc, 'chief');
  await person('pmaster', ['master'], ids.svc, 'master');
  await person('pwork', ['worker'], ids.svc, 'worker');
  await person('dchief', ['chief'], ids.duty, 'chief');
  await person('dwork', ['worker'], ids.duty, 'worker');
  await person('alone', ['worker'], ids.empty, 'worker');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('исполнителем бывает только тот, кто вправе выполнять', () => {
  it('начальнику назначить нельзя, мастеру и работнику можно; мастер сам начинает и заканчивает', async () => {
    const x = await task(ids.svc!);
    expect(await call('pdisp', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.pchief })).toMatchObject({ status: 409, body: { code: 'not_performer' } });
    expect(await call('pdisp', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.dwork })).toMatchObject({ status: 409, body: { code: 'not_in_service' } });
    expect((await call('pdisp', 'GET', `/tasks/${x.id}`)).body).toMatchObject({ status: 'new', assigneeId: null });
    expect((await call('pdisp', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.pmaster })).status).toBe(200);
    expect((await call('pmaster', 'POST', `/tasks/${x.id}/start`, {})).status).toBe(200);
    expect((await call('pmaster', 'POST', `/tasks/${x.id}/complete`, { note: 'готово' })).status).toBe(200);
  });

  it('в списке «кому назначить» начальника нет', async () => {
    const list = (await call('pdisp', 'GET', `/tasks/workload?serviceId=${ids.svc}`)).body.items.map((i: { personId: string }) => i.personId);
    expect(list.sort()).toEqual([ids.pmaster, ids.pwork].sort());
  });

  it('в смене один начальник — заявка ждёт человека; вышел работник — достаётся ему', async () => {
    expect((await shift(ids.duty!, ids.dchief!)).status).toBe(201);
    expect(await task(ids.duty!)).toMatchObject({ status: 'new', assigneeId: null, needsAttention: true, attentionReason: 'no_one_on_duty' });
    expect((await shift(ids.duty!, ids.dwork!)).status).toBe(201);
    expect(await task(ids.duty!)).toMatchObject({ status: 'assigned', assigneeId: ids.dwork });
  });
});

describe.skipIf(!url)('запись по ходу работы доходит до тех, кто решает', () => {
  const note = (who: string, id: string) => call(who, 'POST', `/tasks/${id}/notes`, { text: 'Нет доступа в квартиру 77' });

  it('от работника — руководителям службы, от руководителя — работнику; без текста и адреса; один раз', async () => {
    const x = await task(ids.svc!);
    await call('pdisp', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.pwork });
    await pushed('task_note');
    expect((await note('pwork', x.id)).status).toBe(201);
    expect(await pushed('task_note')).toEqual(['pchief', 'pmaster']);
    // Время отправки и номер заявки случайны: «77» в них — не квартира.
    const shown = sent.map((m) => ({ ...m, data: { ...m.data, sentAt: '', taskId: '' } }));
    expect(JSON.stringify(shown)).not.toMatch(/77|квартир|доступа|Тайная/);
    expect(await pushed('task_note')).toEqual([]);
    expect((await note('pchief', x.id)).status).toBe(201);
    expect(await pushed('task_note')).toEqual(['pwork']);
  });

  it('руководителей в службе нет — диспетчеру', async () => {
    const x = await task(ids.empty!);
    await call('pdisp', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.alone });
    await pushed('task_note');
    await note('alone', x.id);
    expect(await pushed('task_note')).toEqual(['pdisp']);
  });
});
