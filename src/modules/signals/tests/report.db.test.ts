// Отчёт исполнителя аварийный сигнал не снимает (решение владельца 23.12): его заканчивает только решение человека.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест отчёт и авария');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
});
afterAll(async () => k?.close());

let houses = 100;
const house = async () =>
  (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }])).rows[0].id as string;
const call = async (text: string, houseId?: string) => k.phoneCall(text, k.ids.wt!, houseId ?? (await house()));
const post = async (who: string, path: string, body: object = {}) => {
  const res = await k.call(who, 'POST', path, body);
  expect([path, res.status, res.body.code]).toEqual([path, 200, undefined]);
  return res.body;
};
const assign = (id: string) => post('chief', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
const complete = (id: string) => post('worker', `/tasks/${id}/complete`);
const danger = (id: string, description: string) => k.call('duty', 'PATCH', `/tasks/${id}`, { description });
const emergencies = async (min = 0) => (await k.run(min)).filter((x) => x.endsWith(':emergency'));
const signal = (id: string) => k.signal('emergency', id);
const BOTH = ['chief:emergency', 'duty:emergency'];

describe.skipIf(!url)('работу сдали, а приёмки ещё не было', () => {
  it('сигнал держится и зовёт дальше, повторный отчёт и возврат его не сбивают; отменить заявку раньше решения нельзя', async () => {
    const id = await call('Капает кран');
    await assign(id);
    await danger(id, 'Капает кран. Пахнет газом');
    expect(await emergencies()).toEqual(BOTH);
    const { id: first } = await signal(id);
    await complete(id);
    expect((await k.call('worker', 'POST', `/tasks/${id}/complete`, {})).body.code).toBe('bad_status');
    expect((await emergencies(6)).length).toBeGreaterThan(0);
    expect(await signal(id)).toMatchObject({ id: first, ended_at: null });
    await post('chief', `/tasks/${id}/return`, { reason: 'Проверьте газ' });
    await k.run(6);
    await complete(id);
    await k.run(6);
    expect(await signal(id)).toMatchObject({ id: first, ended_at: null });
    await post('chief', `/tasks/${id}/return`, { reason: 'Приедет газовая служба' });
    const early = await k.call('chief', 'POST', `/tasks/${id}/cancel`, { reason: 'Занимается газовая служба' });
    expect([early.status, early.body.code]).toEqual([409, 'emergency_active']);
    expect((await k.end(id)).status).toBe(200);
    await post('chief', `/tasks/${id}/cancel`, { reason: 'Занимается газовая служба' });
    expect((await signal(id)).end_reason).toBe('resolved');
  });

  it('опасность была с самого начала, сдали раньше первой проверки — сигнал всё равно открывается', async () => {
    const id = await call('Пахнет газом');
    await assign(id);
    await complete(id);
    expect(await emergencies()).toEqual(BOTH);
  });

  it('человек решил «не авария» — по той же сданной заявке второй раз не зовём', async () => {
    const id = await call('Пахнет газом');
    await assign(id);
    await complete(id);
    await k.run();
    expect((await k.end(id, 'dismiss')).status).toBe(200);
    expect(await emergencies()).toEqual([]);
    await k.run(30);
    expect(k.sent.filter((s) => s.data.taskId === id && s.data.signalKind === 'emergency')).toEqual([]);
    expect((await signal(id)).end_reason).toBe('dismissed');
  });
});

describe.skipIf(!url)('сигнал приняли: сдвинулось ли дело', () => {
  it('приняли сигнал о работе, сданной до него: проверка видит, что дело стоит, и зовёт снова', async () => {
    const id = await call('Пахнет газом');
    await assign(id);
    await complete(id);
    await k.sql(`update core.tasks set done_at = now() - interval '1 minute' where id = $1`, [id]);
    await k.run();
    await post('duty', `/signals/${(await signal(id)).id}/accept`);
    expect((await emergencies(200)).length).toBeGreaterThan(0);
    expect((await signal(id)).accepted_by).toBeNull();
  });

  it('приняли сигнал, работу сделали после него — проверка не зовёт, ждём приёмку', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    await post('duty', `/signals/${(await signal(id)).id}/accept`);
    await assign(id);
    await complete(id);
    await k.run(200);
    expect(k.sent.filter((s) => s.data.taskId === id && s.data.signalKind === 'emergency')).toEqual([]);
    expect(await signal(id)).toMatchObject({ accepted_by: k.ids.duty, ended_at: null });
  });
});

describe.skipIf(!url)('подтверждённая авария дома', () => {
  const confirmed = async (houseId: string) => {
    const id = await call('Пахнет газом', houseId);
    await k.run();
    await post('duty', `/signals/${(await signal(id)).id}/confirm`);
    return id;
  };

  it('всё сдано, приёмки ещё нет: новое обращение к ней молча не присоединяется', async () => {
    const at = await house();
    const first = await confirmed(at);
    await assign(first);
    await complete(first);
    await k.run();
    const again = await call('Пахнет газом', at);
    expect(await emergencies()).toEqual(BOTH);
    expect((await signal(again)).ended_at).toBeNull();
    expect((await k.call('duty', 'GET', `/tasks/${again}`)).body.emergencyConfirmed).toBe(false);
  });

  it('много обращений после сдачи — новая авария с новым сигналом, а не прежняя подтверждённая', async () => {
    const at = await house();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await call('Батареи холодные', at));
    await k.run();
    const old = await signal(ids[0]!);
    await post('duty', `/signals/${old.id}/confirm`);
    for (const id of ids) {
      await assign(id);
      await complete(id);
    }
    await k.run();
    expect((await k.sql(`select ended_at from core.signals where id = $1`, [old.id])).rows[0].ended_at).toBeNull();
    const next = await call('Батареи снова холодные', at);
    expect(await emergencies()).toEqual(BOTH);
    expect((await signal(next)) ?? (await signal(ids[0]!))).not.toMatchObject({ id: old.id });
  });

  it('сосед по группе уже сдан: та же опасность в другой заявке — новый сигнал', async () => {
    const at = await house();
    const first = await confirmed(at);
    const second = await call('Пахнет газом', at);
    await k.run();
    await k.sql(`update core.tasks set hazard = null where id = $1`, [second]);
    await assign(first);
    await complete(first);
    await k.run();
    expect((await k.signal('emergency', second)).ended_at).toBeNull();
    await danger(second, 'Человек без сознания');
    expect(await emergencies()).toEqual(BOTH);
  });
});
