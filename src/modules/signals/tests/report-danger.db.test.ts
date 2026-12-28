// Отчёт ждал разбора, а в заявке появилась опасность: принятие отчёта не закрывает заявку и не гасит сигнал (владелец, 23.12.2026).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';
import { Kit } from './kit.ts';

usePhotosDir();
let k: Kit;
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Отчёт и опасность');
  s = new Scene(k.t);
  await s.build();
  await k.person('duty', ['dispatcher']);
});
afterAll(async () => k?.close());

type Task = { id: string };
const gas = async (task: Task) =>
  expect((await s.call('disp', 'PATCH', `/tasks/${task.id}`, { description: 'Капает кран. Сильно пахнет газом' })).status).toBe(200);
const reassign = (task: Task) => s.call('disp', 'POST', `/tasks/${task.id}/assign`, { assigneeId: s.world.w2 });
const alarm = async (task: Task) =>
  (await k.sql(`select id, ended_at as ended, accepted_by as taken from core.signals where kind = 'emergency' and task_id = $1 order by opened_at desc`, [task.id])).rows[0];

/** Отчёт прежнего исполнителя лежит у начальника. */
async function held() {
  const task = await s.assigned();
  await reassign(task);
  const body = s.input(task);
  expect((await s.send('w1', task.id, body)).body.state).toBe('awaiting_review');
  return { task, id: body.id };
}

const end = async (task: Task, how: 'resolve' | 'dismiss' = 'resolve') =>
  expect((await k.end(task.id, how, {}, 'chief')).status).toBe(200);
const accepted = async (id: string) =>
  expect(await s.act('chief', id, 'accept', {})).toMatchObject({ status: 200, body: { state: 'accepted' } });

async function refused(task: Task, id: string, body: object = {}) {
  const r = await s.act('chief', id, 'accept', body);
  expect(r).toMatchObject({ status: 409, body: { code: 'emergency_active' } });
  expect(r.body.message).toContain('Авария устранена');
  expect((await s.task(task.id)).status).not.toBe('closed');
  expect((await s.call('chief', 'GET', `/task-reports/${id}`)).body).toMatchObject({ state: 'awaiting_review', text: 'Заменил кран' });
}

describe.skipIf(!url)('отчёт принимают после сообщения об опасности', () => {
  it('авария идёт — отказ, даже если сигнал приняли; отметили «Авария устранена» — отчёт принимается', async () => {
    const { task, id } = await held();
    await gas(task);
    await k.run();
    await refused(task, id);
    await k.run(1);
    const signal = await alarm(task);
    expect(signal).toMatchObject({ ended: null, taken: null });
    expect((await s.call('chief', 'POST', `/signals/${signal.id}/accept`)).status).toBe(200);
    await refused(task, id);
    await end(task);
    await accepted(id);
    expect((await s.task(task.id)).status).toBe('closed');
  });

  it('проверка сигналов ещё не прошла — тоже отказ', async () => {
    const { task, id } = await held();
    await gas(task);
    await refused(task, id);
    await k.run();
    expect(await alarm(task)).toMatchObject({ ended: null });
  });

  it('об опасности написали до того, как отчёт дошёл без сети', async () => {
    const task = await s.assigned();
    await gas(task);
    await k.run();
    await reassign(task);
    const body = s.input(task);
    expect((await s.send('w1', task.id, body)).body.state).toBe('awaiting_review');
    await refused(task, body.id);
  });

  it('опасность появилась, пока досылалось последнее фото', async () => {
    const task = await s.assigned();
    await reassign(task);
    const photo = randomUUID();
    const body = s.input(task, { photoIds: [photo] });
    expect((await s.send('w1', task.id, body)).body.state).toBe('uploading');
    await gas(task);
    expect((await s.photo('w1', body.id, photo)).body).toMatchObject({ state: 'awaiting_review', photosUploaded: 1 });
    await refused(task, body.id);
  });
});

describe.skipIf(!url)('решение человека по опасности и отчёт', () => {
  it('аварию устранили, но назвали новую опасность — снова отказ', async () => {
    const { task, id } = await held();
    await gas(task);
    await k.run();
    await end(task);
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { description: 'Сильно пахнет газом. Начался пожар' });
    await refused(task, id);
    await k.run();
    await refused(task, id);
  });

  it('принять, не закрывая заявку, можно сразу: сигнал остаётся', async () => {
    const { task, id } = await held();
    await gas(task);
    await k.run();
    await refused(task, id, { currentWork: 'close' });
    expect(await s.act('chief', id, 'accept', { currentWork: 'continue' })).toMatchObject({ status: 200, body: { state: 'accepted' } });
    await k.run(1);
    expect(await alarm(task)).toMatchObject({ ended: null, taken: null });
    expect((await s.task(task.id)).status).toBe('assigned');
  });

  it('человек снял пометку «авария» — отчёт закрывает заявку, как обычно', async () => {
    const { task, id } = await held();
    await gas(task);
    await k.run();
    await end(task, 'dismiss');
    await accepted(id);
    expect((await s.task(task.id)).status).toBe('closed');
  });
});
