// Опасность появилась в уже созданной заявке: правка описания и вид работ (слова жителя вдогонку — resident.db.test.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other = '';
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест опасность при правке');
  other = (await k.call('admin', 'POST', '/services', { title: 'ЖЭУ другое', deliveryMode: 'manual' })).body.id;
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('chiefb', ['chief'], 'chief', other);
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

let houses = 10;
const house = async () => {
  const text = `ул. Выдуманная, ${++houses}`;
  const id = (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text }])).rows[0].id as string;
  return { houseId: id, text };
};
const call = async (text: string, wt: string | null = k.ids.wt!, houseId?: string) => k.phoneCall(text, wt, houseId ?? (await house()).houseId);
const emergencies = async (min = 0) => (await k.run(min)).filter((x) => x.endsWith(':emergency'));
const edit = async (id: string, body: object) => {
  const res = await k.call('duty', 'PATCH', `/tasks/${id}`, body);
  expect([res.status, res.body.code]).toEqual([200, undefined]);
  return res.body;
};
const get = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;
const act = async (id: string, what: string) =>
  expect((await k.call('duty', 'POST', `/signals/${(await k.signal('emergency', id)).id}/${what}`)).status).toBe(200);
const BOTH = ['chief:emergency', 'duty:emergency'];

describe.skipIf(!url)('диспетчер дописал опасность в заявку', () => {
  it('сигнал идёт сразу; первый текст и исполнитель прежние; в журнале вид опасности без текста', async () => {
    const id = await call('Капает кран');
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    await k.run();
    const saved = await edit(id, { description: 'Капает кран. Пахнет газом' });
    expect(saved).toMatchObject({ hazard: 'gas', originalText: 'Капает кран', status: 'assigned', assigneeId: k.ids.worker });
    expect(await emergencies()).toEqual(BOTH);
    const j = await k.sql(`select details from audit.journal where object_id = $1 and action = 'tasks.edit'`, [id]);
    expect(j.rows[0].details).toMatchObject({ hazard: 'gas' });
    expect(JSON.stringify(j.rows)).not.toContain('Капает');
  });

  it('убрали слова — опасность остаётся; человек снял — правка запятой её не возвращает, другая опасность — новый сигнал', async () => {
    const id = await call('Пахнет газом');
    expect(await emergencies()).toEqual(BOTH);
    expect((await edit(id, { description: 'Капает кран' })).hazard).toBe('gas');
    await edit(id, { description: 'Пахнет газом' });
    expect((await k.end(id, 'dismiss')).status).toBe(200);
    expect((await edit(id, { description: 'Пахнет, газом' })).hazard).toBeNull();
    expect(await emergencies()).toEqual([]);
    expect((await edit(id, { description: 'Пахнет, газом. Человек без сознания' })).hazard).toBe('medical');
    expect(await emergencies()).toEqual(BOTH);
  });

  it('заявке больше суток: опасность случилась сейчас, сигнал идёт', async () => {
    const id = await call('Капает кран');
    await k.sql(`update core.tasks set received_at = now() - interval '5 days', created_at = now() - interval '5 days' where id = $1`, [id]);
    await k.run();
    await edit(id, { description: 'Пахнет газом' });
    expect(await emergencies()).toEqual(BOTH);
  });

  it('тихая задача аварией не становится', async () => {
    const id = await call('Капает кран');
    await k.sql(`update core.tasks set quiet = true where id = $1`, [id]);
    expect((await edit(id, { description: 'Пахнет газом' })).hazard).toBeNull();
    expect(await emergencies()).toEqual([]);
  });
});

describe.skipIf(!url)('новая опасность в заявке, авария которой уже известна', () => {
  it('не приняли — о другой сразу узнают все тем же сигналом; приняли — о третьей сообщает новый', async () => {
    const id = await call('Прорвало трубу, хлещет кипяток');
    expect(await emergencies()).toEqual(BOTH);
    const first = (await k.signal('emergency', id)).id;
    await edit(id, { description: 'Прорвало трубу, хлещет кипяток. Застряли в лифте' });
    expect(await emergencies()).toEqual(BOTH);
    expect((await k.signal('emergency', id)).id).toBe(first);
    await act(id, 'accept');
    expect((await edit(id, { description: 'Прорвало трубу, хлещет кипяток. Застряли в лифте. Пахнет газом' })).hazard).toBe('gas');
    expect(await emergencies()).toEqual(BOTH);
    expect((await k.signal('emergency', id)).id).not.toBe(first);
    expect((await k.sql(`select end_reason from core.signals where id = $1`, [first])).rows[0].end_reason).toBe('cause_gone');
  });

  it('о той же подтверждённой аварии в том же месте второй раз не зовём, без места — зовём', async () => {
    const { houseId } = await house();
    const gas = await call('Пахнет газом в подвале', k.ids.wt, houseId);
    await emergencies();
    await act(gas, 'confirm');
    const id = await call('Капает кран', k.ids.wt2, houseId);
    await k.call('duty', 'POST', `/tasks/${id}/classify`, { workTypeId: k.ids.wt });
    await edit(id, { description: 'Пахнет газом в подвале' });
    expect(await emergencies()).toEqual([]);
    expect(await get(id)).toMatchObject({ hazard: 'gas', emergencyConfirmed: true });
    await edit(await call('Капает кран', k.ids.wt, houseId), { description: 'Пахнет газом' });
    expect(await emergencies()).toEqual(BOTH);
  });
});

describe.skipIf(!url)('вид работ и адрес', () => {
  it('сменили вид работ — опасность и сигнал остаются; опасный вид работ сам открывает сигнал', async () => {
    const id = await call('Пахнет газом', null);
    await emergencies();
    const { id: signal } = await k.signal('emergency', id);
    await k.call('duty', 'POST', `/tasks/${id}/classify`, { workTypeId: k.ids.wt, serviceId: k.ids.svc });
    await k.run();
    expect((await get(id)).hazard).toBe('gas');
    expect(await k.signal('emergency', id)).toMatchObject({ id: signal, ended_at: null });
    const gasType = (await k.call('admin', 'POST', '/work-types', { code: 'sg3', title: 'Запах газа', dueMinutes: 60, serviceId: k.ids.svc })).body.id;
    const [a, b] = [await call('Приезжайте', null), await call('Приезжайте')];
    await k.run();
    expect((await k.call('duty', 'POST', `/tasks/${a}/classify`, { workTypeId: gasType })).body.hazard).toBe('gas');
    expect(await emergencies()).toEqual(BOTH);
    expect((await k.call('duty', 'POST', `/tasks/${b}/transfer`, { serviceId: other, workTypeId: gasType, reason: 'Их дом' })).body.hazard).toBe('gas');
    expect(await emergencies()).toEqual(['chiefb:emergency', 'duty:emergency']);
  });

  it('сменили дом: опасность остаётся, сигнал зовёт ответственных новой службы', async () => {
    const [from, to] = [await house(), await house()];
    const items = [{ houseId: from.houseId, serviceId: k.ids.svc }, { houseId: to.houseId, serviceId: other }];
    await k.call('admin', 'PUT', '/houses/services', { items });
    const plain = (await k.call('admin', 'POST', '/work-types', { code: 'sg4', title: 'Течь', dueMinutes: 60 })).body.id;
    const make = async (description: string) =>
      (await k.call('duty', 'POST', '/tasks', { workTypeId: plain, title: 'Течь', address: from, description })).body.id as string;
    const both = await make('Капает');
    expect(await edit(both, { address: to, description: 'Пахнет газом' })).toMatchObject({ hazard: 'gas', serviceId: other });
    expect(await emergencies()).toEqual(['chiefb:emergency', 'duty:emergency']);
    const later = await make('Пахнет газом');
    expect((await get(later)).serviceId).toBe(k.ids.svc);
    expect(await emergencies()).toEqual(BOTH);
    expect(await edit(later, { address: to })).toMatchObject({ hazard: 'gas', serviceId: other });
    const people = (await k.run(6)) && k.sent.filter((s) => s.data.taskId === later).map((s) => s.who);
    expect(people).toContain('chiefb');
    expect(people).not.toContain('chief');
  });
});

describe.skipIf(!url)('опасность есть, а сигнала об аварии нет', () => {
  it('запись из истории, загруженной при подключении: авария не объявляется, но просрочка не молчит', async () => {
    const id = await k.phoneCall('Пахнет газом', k.ids.wt!, null, 'transferred', 3 * 86_400_000, true);
    await k.sql(`update core.tasks set due_at = now() + interval '1 minute' where id = $1`, [id]);
    const sent = (await k.run(2)) && k.sent.filter((s) => s.data.taskId === id).map((s) => s.data.signalKind);
    expect(sent).toEqual(['overdue']);
  });
});
