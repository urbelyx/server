import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { jpeg, Scene, usePhotosDir } from '../../../testing/reports.ts';
import { runReportSweep } from '../service/report-sweep.ts';

usePhotosDir();
let t: TestDb;
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест разбора отчётов');
  s = new Scene(t);
  await s.build();
});
afterAll(async () => t?.close());

const post = (who: string, id: string, action: string, body?: object) => s.call(who, 'POST', `/tasks/${id}/${action}`, body);
const reassigned = async () => {
  const task = await s.assigned();
  await post('disp', task.id, 'assign', { assigneeId: s.world.w2 });
  return task;
};
const events = (r: { timeline: { event: string }[] }) => r.timeline.map((e) => e.event);

describe.skipIf(!url)('заявку передали, пока не было сети', () => {
  it('отчёт и фото сохраняются отдельно; заявка и её данные бывшему исполнителю не открываются', async () => {
    const task = await reassigned();
    const p = randomUUID();
    const body = s.input(task, { photoIds: [p] });
    expect((await s.send('w1', task.id, body)).body.state).toBe('uploading');
    const r = (await s.photo('w1', body.id, p)).body;
    expect(r).toMatchObject({ state: 'awaiting_review', holdReason: 'reassigned', changes: [], contentStamp: null, allowed: [] });
    expect(events(r)).toEqual(expect.arrayContaining(['assigned', 'performed', 'reassigned', 'received']));
    expect(JSON.stringify(r)).not.toMatch(/Отчётная|9990001122|Капает/);
    expect((await s.call('w1', 'GET', `/tasks/${task.id}`)).body.code).toBe('task_transferred');
    expect((await post('w1', task.id, 'complete', { note: 'x' })).status).toBe(404);
    expect(await s.task(task.id)).toMatchObject({ status: 'assigned', assigneeId: s.world.w2, photoCount: 0 });
    const seen = (await s.call('w2', 'GET', `/tasks/${task.id}/reports`)).body.items;
    expect(seen).toMatchObject([{ id: body.id, authorName: 'Тест w1', text: 'Заменил кран', allowed: [] }]);
    expect((await s.call('w2', 'GET', `/task-reports/${body.id}/photos/${p}`)).status).toBe(200);
    // Отчёт нового исполнителя чужие снимки себе не забирает.
    await post('w2', task.id, 'complete', { note: 'Проверил' });
    expect((await s.task(task.id)).photoCount).toBe(0);
  });

  it('свободные снимки бывшего исполнителя, загруженные раньше, уходят в его отчёт', async () => {
    const task = await s.assigned();
    const token = (t.api as unknown as { tokens: Map<string, string> }).tokens.get('w1');
    const up = await t.api.app.inject({ method: 'POST', url: `/tasks/${task.id}/photos`, payload: jpeg(5), headers: { authorization: `Bearer ${token}`, 'content-type': 'image/jpeg' } });
    expect(up.statusCode).toBe(201);
    await post('disp', task.id, 'assign', { assigneeId: s.world.w2 });
    const r = (await s.send('w1', task.id, s.input(task))).body;
    expect(r).toMatchObject({ state: 'awaiting_review', photosUploaded: 1, photos: [{ id: up.json().id, uploaded: true }] });
  });

});

describe.skipIf(!url)('решение по отчёту', () => {
  it('принимает только начальник: не автор, не новый исполнитель, не мастер, не диспетчер, не директор', async () => {
    const task = await reassigned();
    const body = s.input(task);
    await s.send('w1', task.id, body);
    for (const who of ['w1', 'w2', 'master', 'disp', 'director', 'chief2']) {
      expect([403, 404], who).toContain((await s.act(who, body.id, 'accept')).status);
    }
    expect((await s.act('master', body.id, 'opinion', { text: 'Позвонил, всё сделано' })).body).toMatchObject({ opinion: 'Позвонил, всё сделано', opinionByName: 'Тест master' });
    expect((await s.act('chief', body.id, 'accept')).body).toMatchObject({ state: 'accepted', decidedByName: 'Тест chief' });
    expect(await s.task(task.id)).toMatchObject({ status: 'closed', resultNote: 'Заменил кран' });
    const note = (await s.call('disp', 'GET', `/tasks/${task.id}/notes`)).body.items.at(-1);
    expect(note).toMatchObject({ kind: 'complete', authorName: 'Тест w1', performedAt: body.performedAt });
    expect((await s.act('chief', body.id, 'reject', { reason: 'Поздно' })).body.code).toBe('bad_state');
  });

  it('новый исполнитель приступил — без отдельного решения не принять; «продолжать» оставляет его работу', async () => {
    const task = await reassigned();
    const body = s.input(task);
    await s.send('w1', task.id, body);
    await post('w2', task.id, 'start');
    expect((await s.call('chief', 'GET', `/task-reports/${body.id}`)).body.currentWorkStarted).toBe(true);
    expect(await s.act('chief', body.id, 'accept')).toMatchObject({ status: 409, body: { code: 'current_work_decision_required' } });
    expect((await s.act('chief', body.id, 'accept', { currentWork: 'continue' })).body.state).toBe('accepted');
    expect(await s.task(task.id)).toMatchObject({ status: 'in_progress', assigneeId: s.world.w2 });
    const second = await reassigned();
    const b2 = s.input(second);
    await s.send('w1', second.id, b2);
    await post('w2', second.id, 'start');
    await s.act('chief', b2.id, 'accept', { currentWork: 'close' });
    expect((await s.task(second.id)).status).toBe('closed');
  });

});

describe.skipIf(!url)('неполный и отклонённый отчёт', () => {
  it('пока дошли не все фото, принять нельзя; не принять можно', async () => {
    const task = await reassigned();
    const body = s.input(task, { photoIds: [randomUUID(), randomUUID()] });
    await s.send('w1', task.id, body);
    await s.photo('w1', body.id, body.photoIds[0]!);
    expect(await s.act('chief', body.id, 'accept')).toMatchObject({ status: 409, body: { code: 'photos_incomplete' } });
    expect((await s.call('chief', 'GET', `/task-reports/${body.id}`)).body).toMatchObject({ photosUploaded: 1, photosExpected: 2, allowed: ['opinion', 'reject'] });
    expect((await s.act('chief', body.id, 'reject', { reason: 'Пришлите заново' })).status).toBe(200);
    expect((await s.photo('w1', body.id, body.photoIds[1]!)).body.code).toBe('bad_state');
  });

  it('одно назначение — один отчёт; после отказа исправление — новая версия, прежняя цела', async () => {
    const task = await reassigned();
    const p = randomUUID();
    const first = s.input(task, { photoIds: [p] });
    await s.send('w1', task.id, first);
    await s.photo('w1', first.id, p);
    expect((await s.send('w1', task.id, s.input(task))).body.code).toBe('report_exists');
    await s.act('chief', first.id, 'reject', { reason: 'Непонятно, что сделано' });
    const mine = (await s.call('w1', 'GET', `/task-reports/${first.id}`)).body;
    expect(mine).toMatchObject({ state: 'rejected', decisionNote: 'Непонятно, что сделано', allowed: ['correct'] });
    const fixed = s.input(task, { text: 'Заменил кран и прокладку', photoIds: [p] });
    expect((await s.send('w1', task.id, fixed)).body).toMatchObject({ state: 'awaiting_review', revision: 2, chainId: first.id, photosUploaded: 1 });
    expect((await s.call('w1', 'GET', `/task-reports/${first.id}`)).body.allowed).toEqual([]);
    const refused = (await s.call('w1', 'GET', '/task-reports?mine=true&state=rejected')).body.items;
    expect(refused.map((r: { id: string }) => r.id)).not.toContain(first.id);
    const all = (await s.call('chief', 'GET', `/tasks/${task.id}/reports`)).body.items;
    expect(all.map((r: { revision: number; state: string; text: string }) => [r.revision, r.state, r.text])).toEqual([
      [2, 'awaiting_review', 'Заменил кран и прокладку'], [1, 'rejected', 'Заменил кран'],
    ]);
  });
});

describe.skipIf(!url)('отмена и другая служба', () => {
  it('отменённая заявка: отчёт в истории, статус не меняется даже после принятия', async () => {
    const task = await s.assigned();
    await post('disp', task.id, 'cancel', { reason: 'Житель отказался' });
    const body = s.input(task);
    expect((await s.send('w1', task.id, body)).body).toMatchObject({ state: 'awaiting_review', holdReason: 'cancelled' });
    expect((await s.act('chief', body.id, 'accept')).body.state).toBe('accepted');
    expect((await s.task(task.id)).status).toBe('cancelled');
    expect(await s.history(task.id)).toEqual(expect.arrayContaining(['report_received', 'report_held', 'report_accepted']));
  });

  it('другая служба: видят обе, решает та, где заявка сейчас', async () => {
    const task = await s.assigned();
    await post('disp', task.id, 'transfer', { serviceId: s.world.s2, reason: 'Не наш дом' });
    const body = s.input(task);
    expect((await s.send('w1', task.id, body)).body).toMatchObject({ holdReason: 'transferred', serviceName: 'ЖЭУ 1' });
    const waiting = async (who: string) => (await s.call(who, 'GET', '/task-reports')).body.items.find((r: { id: string }) => r.id === body.id);
    expect(await waiting('chief')).toMatchObject({ allowed: [], changes: [] });
    expect((await waiting('chief2')).allowed).toEqual(expect.arrayContaining(['accept', 'reject']));
    expect((await s.act('chief', body.id, 'accept')).status).toBe(404);
    expect((await s.act('chief2', body.id, 'accept')).body.state).toBe('accepted');
  });

});

describe.skipIf(!url)('работник не подтвердил', () => {
  it('работник молчит: мастер забирает на разбор; решение — за начальником', async () => {
    const task = await s.assigned();
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { description: 'Льёт' });
    const body = s.input(task);
    await s.send('w1', task.id, body);
    expect((await s.act('chief', body.id, 'accept')).body.code).toBe('bad_state');
    expect((await s.act('master', body.id, 'take-over')).body).toMatchObject({ state: 'awaiting_review', holdReason: 'content_changed' });
    expect((await s.act('chief', body.id, 'accept')).body.state).toBe('accepted');
    expect((await s.task(task.id)).status).toBe('closed');
  });

  it('заявку передали, пока ждали работника: фоновая проверка отдаёт отчёт на разбор', async () => {
    const task = await s.assigned();
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { description: 'Льёт' });
    const body = s.input(task);
    const held = (await s.send('w1', task.id, body)).body;
    await post('disp', task.id, 'assign', { assigneeId: s.world.w2 });
    expect(await runReportSweep(t.appPool)).toBeGreaterThan(0);
    const now = (await s.call('w1', 'GET', `/task-reports/${body.id}`)).body;
    expect(now).toMatchObject({ state: 'awaiting_review', holdReason: 'reassigned', changes: [], allowed: [] });
    expect((await s.act('w1', body.id, 'confirm', { contentStamp: held.contentStamp })).body.code).toBe('bad_state');
    expect(await runReportSweep(t.appPool)).toBe(0);
  });

  it('передали прямо перед подтверждением — подтверждать нечего, отчёт на разбор', async () => {
    const task = await s.assigned();
    await s.call('disp', 'PATCH', `/tasks/${task.id}`, { description: 'Льёт' });
    const body = s.input(task);
    const held = (await s.send('w1', task.id, body)).body;
    await post('disp', task.id, 'cancel', { reason: 'Отбой' });
    expect((await s.act('w1', body.id, 'confirm', { contentStamp: held.contentStamp })).body).toMatchObject({ state: 'awaiting_review', holdReason: 'cancelled' });
  });
});

describe.skipIf(!url)('список ждущих отчётов: кому что видно', () => {
  it('рабочий двух служб, замещающий в одной, видит отчёты только её', async () => {
    const listed = async (who: string) => (await s.call(who, 'GET', '/task-reports?limit=100')).body.items.map((r: { id: string }) => r.id);
    // От прежних проверок остались другие отчёты — смотрим только на эти два.
    const seen = async (who: string) => (await listed(who)).filter((id: string) => id === here.id || id === there.id);
    const held = async () => {
      const task = await s.assigned();
      await s.call('disp', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Отбой' });
      const body = s.input(task);
      await s.send('w1', task.id, body);
      return { task, id: body.id };
    };
    const position = 'worker';
    const both = await s.person('both', ['worker'], [{ serviceId: s.world.s1, position }, { serviceId: s.world.s2, position }]);
    const here = await held();
    const moved = await s.assigned();
    await s.call('disp', 'POST', `/tasks/${moved.id}/transfer`, { serviceId: s.world.s2, reason: 'Не наша' });
    const there = s.input(moved);
    await s.send('w1', moved.id, there);
    expect(await seen('both')).toEqual([]);
    const endsAt = new Date(Date.now() + 86_400_000).toISOString();
    const given = await s.call('admin', 'POST', `/services/${s.world.s2}/stand-ins`, { personId: both, kind: 'deputy', reason: 'Приказ (проверка)', endsAt });
    expect(given.body).toMatchObject({ state: 'active' });
    expect(await seen('both')).toEqual([there.id]);
    expect(await seen('chief')).toEqual([here.id, there.id]);
    expect((await s.act('both', there.id, 'accept', {})).body.state).toBe('accepted');
  });
});
