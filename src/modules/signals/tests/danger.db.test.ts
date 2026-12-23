// Опасность появилась в уже созданной заявке: правка описания, вид работ, слова жителя вдогонку.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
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
    await act(id, 'dismiss');
    expect((await edit(id, { description: 'Пахнет газом, у подъезда' })).hazard).toBeNull();
    expect(await emergencies()).toEqual([]);
    expect((await edit(id, { description: 'Пахнет газом, у подъезда. Человек без сознания' })).hazard).toBe('medical');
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
  it('прежнюю приняли — о другой сообщает новый сигнал; не приняли — ступени не начинаются заново', async () => {
    const id = await call('Прорвало трубу, хлещет кипяток');
    expect(await emergencies()).toEqual(BOTH);
    const first = (await k.signal('emergency', id)).id;
    await edit(id, { description: 'Прорвало трубу, хлещет кипяток. Застряли в лифте' });
    expect(await emergencies()).toEqual([]);
    expect((await k.signal('emergency', id)).id).toBe(first);
    await act(id, 'accept');
    expect((await edit(id, { description: 'Прорвало трубу, хлещет кипяток. Застряли в лифте. Пахнет газом' })).hazard).toBe('gas');
    expect(await emergencies()).toEqual(BOTH);
    expect((await k.signal('emergency', id)).id).not.toBe(first);
    expect((await k.sql(`select end_reason from core.signals where id = $1`, [first])).rows[0].end_reason).toBe('cause_gone');
  });

  it('о той же подтверждённой аварии дома второй раз не зовём', async () => {
    const { houseId } = await house();
    const gas = await call('Пахнет газом', k.ids.wt, houseId);
    await emergencies();
    await act(gas, 'confirm');
    const id = await call('Капает кран', k.ids.wt2, houseId);
    await k.call('duty', 'POST', `/tasks/${id}/classify`, { workTypeId: k.ids.wt });
    await edit(id, { description: 'Пахнет газом' });
    expect(await emergencies()).toEqual([]);
    expect(await get(id)).toMatchObject({ hazard: 'gas', emergencyConfirmed: true });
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
  it('запись пришла с большим опозданием: авария не объявляется, но просрочка не молчит', async () => {
    const id = await call('Пахнет газом');
    await k.sql(`update core.tasks set received_at = now() - interval '3 days', due_at = now() + interval '1 minute' where id = $1`, [id]);
    const sent = (await k.run(2)) && k.sent.filter((s) => s.data.taskId === id).map((s) => s.data.signalKind);
    expect(sent).toEqual(['overdue']);
  });
});

describe.skipIf(!url)('житель дописал об опасности к своей заявке', () => {
  let bot = '';
  let n = 0;
  const send = async (extra: object) => {
    const e = { eventId: `dg${++n}`, channel: 'max', kind: 'message', chat: { id: 'dg-1', kind: 'dialog' }, sender: { id: 'dg-u', name: 'Тест Житель' }, sentAt: new Date().toISOString(), ...extra };
    expect((await k.t.api.raw('POST', '/channel/events', e, bot)).status).toBeLessThan(300);
  };
  /** Заявка уже связана с жителем; он пишет к ней через кнопку «Дописать». */
  const write = async (text: string) => {
    await send({ kind: 'button', button: 'add:1' });
    await send({ text });
    await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
    await k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  };
  const link = async (task: string) => {
    const r = (await k.sql(`select id from channel.residents where org_id = $1`, [k.orgId])).rows[0].id;
    await k.sql(`insert into channel.task_links (org_id, task_id, channel, chat_id, resident_id, number) values ($1, $2, 'max', 'dg-1', $3, 1)`, [k.orgId, task, r]);
  };

  it('открытая заявка: сигнал; обычные слова — нет; сданная работа — тоже сигнал, и он держится', async () => {
    bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
    await send({ kind: 'started' });
    const id = await call('Капает кран');
    await link(id);
    await k.run();
    await write('Когда вы придёте?');
    expect(await emergencies()).toEqual([]);
    await write('Теперь ещё и сильно пахнет газом');
    expect(await emergencies()).toEqual(BOTH);
    expect(await get(id)).toMatchObject({ hazard: 'gas', originalText: 'Капает кран', description: 'Капает кран' });
    await k.sql(`update core.tasks set status = 'done', done_at = now(), assignee_id = $2 where id = $1`, [id, k.ids.worker]);
    await k.run();
    expect((await k.signal('emergency', id)).end_reason).toBe('cause_gone');
    await write('Опять пахнет газом');
    expect(await emergencies()).toEqual(BOTH);
    await k.run(1);
    expect((await k.signal('emergency', id)).ended_at).toBeNull();
  });
});
