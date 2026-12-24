// Отчёт без сети от нынешнего исполнителя, а в заявке уже новая опасность: работа сдана, сигнал живёт (владелец, 23.12.2026).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { Kit } from './kit.ts';

usePhotosDir();
let k: Kit;
let s: Scene;
let bot = '';
let n = 0;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Свой отчёт и опасность');
  s = new Scene(k.t);
  await s.build();
  await k.person('duty', ['dispatcher']);
  await k.shift('duty', -60, 600);
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await event({ kind: 'started' });
});
afterAll(async () => k?.close());

type Task = { id: string };
const event = async (extra: object) => {
  const e = { eventId: `od${++n}`, channel: 'max', kind: 'message', chat: { id: 'od-1', kind: 'dialog' }, sender: { id: 'od-u', name: 'Тест Житель' }, sentAt: new Date().toISOString(), ...extra };
  expect((await k.t.api.raw('POST', '/channel/events', e, bot)).status).toBe(202);
};
/** Житель через бота дописывает к своей заявке, что пахнет газом. Карточку работника это не меняет. */
async function residentSmellsGas(task: Task) {
  await k.sql(`delete from channel.task_links where org_id = $1`, [k.orgId]);
  await k.sql(`insert into channel.task_links (org_id, task_id, channel, chat_id, resident_id, number)
    select $1, $2, 'max', 'od-1', id, 1 from channel.residents where org_id = $1`, [k.orgId, task.id]);
  await event({ kind: 'button', button: 'add:1' });
  await event({ text: 'Сильно пахнет газом' });
  await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
  await k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  expect((await s.task(task.id)).hazard).toBe('gas');
}
const dispatcherSmellsGas = async (task: Task) =>
  expect((await s.call('disp', 'PATCH', `/tasks/${task.id}`, { description: 'Капает кран. Сильно пахнет газом' })).status).toBe(200);
const signals = async (task: Task) =>
  (await k.sql(`select id, ended_at as ended, accepted_by as taken from core.signals where kind = 'emergency' and task_id = $1`, [task.id])).rows;
async function started() {
  const task = await s.assigned();
  return (await s.call('w1', 'POST', `/tasks/${task.id}/start`)).body;
}
async function stillAlarmed(task: Task) {
  expect((await s.task(task.id)).status).toBe('done');
  await k.run(1);
  expect(await signals(task)).toEqual([expect.objectContaining({ ended: null })]);
  expect((await s.call('chief', 'POST', `/tasks/${task.id}/confirm`)).body.code).toBe('emergency_active');
}

describe.skipIf(!url)('старый отчёт исполнителя сигнал не гасит', () => {
  // Случай Codex (late.db.test.ts, второе ревью): житель написал боту о газе, а отчёт составлен раньше.
  it.each([true, false])('житель написал о газе, проверка сигналов прошла до отчёта: %s', async (first) => {
    const task = await started();
    const body = s.input(task);
    await residentSmellsGas(task);
    if (first) await k.run();
    expect(await signals(task)).toHaveLength(first ? 1 : 0);
    expect((await s.send('w1', task.id, body)).body.state).toBe('submitted');
    await stillAlarmed(task);
  });

  it('работник подтвердил отчёт после правки заявки', async () => {
    const task = await started();
    const body = s.input(task);
    await dispatcherSmellsGas(task);
    await k.run();
    const held = await s.send('w1', task.id, body);
    expect(held.body.state).toBe('awaiting_worker');
    expect((await s.act('w1', body.id, 'confirm', { contentStamp: held.body.contentStamp })).body.state).toBe('submitted');
    await stillAlarmed(task);
  });

  it('последнее фото дошло после сообщения о газе', async () => {
    const task = await started();
    const photo = randomUUID();
    const body = s.input(task, { photoIds: [photo] });
    expect((await s.send('w1', task.id, body)).body.state).toBe('uploading');
    await residentSmellsGas(task);
    await k.run();
    expect((await s.photo('w1', body.id, photo)).body.state).toBe('submitted');
    await stillAlarmed(task);
  });
});

describe.skipIf(!url)('сигнал приняли, и пришёл отчёт', () => {
  const afterAccept = async (performedAt?: () => string) => {
    const task = await started();
    const body = s.input(task);
    await residentSmellsGas(task);
    await k.run();
    expect((await s.call('duty', 'POST', `/signals/${(await signals(task))[0].id}/accept`)).status).toBe(200);
    const at = performedAt?.();
    expect((await s.send('w1', task.id, at ? { ...body, performedAt: at, composedAt: at } : body)).body.state).toBe('submitted');
    await k.run(200);
    return (await signals(task))[0];
  };

  it('работа сделана до сигнала — это не движение по аварии, зовём снова', async () => {
    expect(await afterAccept()).toMatchObject({ ended: null, taken: null });
  });

  it('работа сделана после сигнала — ждём решения, повторно не зовём', async () => {
    expect(await afterAccept(() => new Date().toISOString())).toMatchObject({ ended: null, taken: k.ids.duty });
  });
});
