import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { jpeg, Scene, usePhotosDir } from '../../../testing/reports.ts';

usePhotosDir();
let t: TestDb;
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест отчётов');
  s = new Scene(t);
  await s.build();
});
afterAll(async () => t?.close());

const edit = (id: string, body: object) => s.call('disp', 'PATCH', `/tasks/${id}`, body);

describe.skipIf(!url)('отчёт с телефона: приём', () => {
  it('ничего не менялось — уходит сам, три времени остаются у записи; повтор не создаёт второй', async () => {
    const task = await s.assigned();
    const body = s.input(task);
    const r = await s.send('w1', task.id, body);
    expect(r).toMatchObject({ status: 201, body: { state: 'submitted', revision: 1, holdReason: null } });
    expect(await s.task(task.id)).toMatchObject({ status: 'done', resultNote: 'Заменил кран' });
    const again = await s.send('w1', task.id, { ...body, sentAt: new Date().toISOString() });
    expect(again).toMatchObject({ status: 201, body: { id: body.id, state: 'submitted' } });
    const other = await s.send('w1', task.id, { ...body, text: 'Совсем другое' });
    expect(other).toMatchObject({ status: 409, body: { code: 'report_id_reused' } });
    const notes = (await s.call('disp', 'GET', `/tasks/${task.id}/notes`)).body.items;
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'complete', reportId: body.id, performedAt: body.performedAt, composedAt: body.composedAt, sentAt: body.sentAt });
  });

  it('срок и комментарий отчёт не задерживают; без данных об увиденном — как прежний способ', async () => {
    const task = await s.assigned();
    await s.call('chief', 'POST', `/tasks/${task.id}/notes`, { text: 'Возьмите прокладку' });
    await t.admin.query(`update core.tasks set due_at = now() + interval '9 days' where id = $1`, [task.id]);
    expect((await s.send('w1', task.id, s.input(task))).body.state).toBe('submitted');
    const old = await s.assigned();
    await edit(old.id, { address: { text: 'ул. Новая, 2' } });
    expect((await s.send('w1', old.id, s.input(old, { seen: undefined }))).body.state).toBe('submitted');
  });

  it('фото: пока пришли не все — загрузка; последнее решает; повтор снимка безопасен, другой с тем же номером — отказ', async () => {
    const task = await s.assigned();
    const [p1, p2] = [randomUUID(), randomUUID()];
    const body = s.input(task, { photoIds: [p1, p2] });
    expect((await s.send('w1', task.id, body)).body).toMatchObject({ state: 'uploading', photosExpected: 2, photosUploaded: 0, allowed: ['upload'] });
    expect((await s.photo('w1', body.id, p1, jpeg(1))).body).toMatchObject({ state: 'uploading', photosUploaded: 1 });
    expect((await s.photo('w1', body.id, p1, jpeg(1)))).toMatchObject({ status: 200, body: { photosUploaded: 1 } });
    expect((await s.photo('w1', body.id, p1, jpeg(9)))).toMatchObject({ status: 409, body: { code: 'photo_id_reused' } });
    expect((await s.photo('w1', body.id, randomUUID())).status).toBe(404);
    expect((await s.photo('w2', body.id, p2)).status).toBe(404);
    expect(await s.task(task.id)).toMatchObject({ status: 'assigned', photoCount: 0 });
    expect((await s.photo('w1', body.id, p2, jpeg(2))).body).toMatchObject({ state: 'submitted', photosUploaded: 2 });
    expect(await s.task(task.id)).toMatchObject({ status: 'done', photoCount: 2 });
    const noteId = (await s.call('disp', 'GET', `/tasks/${task.id}/notes`)).body.items[0].id;
    const photos = (await s.call('disp', 'GET', `/tasks/${task.id}/photos`)).body.items;
    expect(photos.map((p: { noteId: string }) => p.noteId)).toEqual([noteId, noteId]);
    expect((await s.call('disp', 'GET', `/task-reports/${body.id}/photos/${p1}`)).status).toBe(200);
  });

});

describe.skipIf(!url)('отчёт с телефона: один на назначение', () => {
  it('два телефона разом — один действующий отчёт', async () => {
    const task = await s.assigned();
    const [a, b] = await Promise.all([s.send('w1', task.id, s.input(task)), s.send('w1', task.id, s.input(task))]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)?.body.code).toBe('report_exists');
  });

  it('кто заявку не вёл — «не найдено»; возврат на доработку начинает новый отчёт', async () => {
    const task = await s.assigned();
    expect((await s.send('w2', task.id, s.input(task))).status).toBe(404);
    await s.send('w1', task.id, s.input(task));
    await s.call('chief', 'POST', `/tasks/${task.id}/return`, { reason: 'Переделать' });
    const again = await s.send('w1', task.id, s.input(task, { text: 'Переделал' }));
    expect(again.body).toMatchObject({ state: 'submitted', revision: 1 });
    expect(await s.task(task.id)).toMatchObject({ status: 'done', resultNote: 'Переделал' });
  });
});

describe.skipIf(!url)('отчёт с телефона: содержание изменилось', () => {
  it('работник видит «было» и «стало»; статус заявки не меняется; подтвердил — отчёт уходит', async () => {
    const task = await s.assigned();
    await edit(task.id, { address: { ...task.address, premise: '7', entrance: '2' }, description: 'Льёт' });
    const body = s.input(task);
    const held = (await s.send('w1', task.id, body)).body;
    expect(held).toMatchObject({ state: 'awaiting_worker', holdReason: 'content_changed', allowed: ['confirm'] });
    expect(held.changes).toEqual([
      { field: 'premise', from: '5', to: '7' }, { field: 'entrance', from: '1', to: '2' }, { field: 'description', from: 'Капает кран', to: 'Льёт' },
    ]);
    expect((await s.task(task.id)).status).toBe('assigned');
    expect((await s.call('w1', 'GET', '/task-reports?mine=true')).body.items.map((r: { id: string }) => r.id)).toContain(body.id);
    expect((await s.call('chief', 'GET', '/task-reports')).body.items.map((r: { id: string }) => r.id)).toContain(body.id);
    expect((await s.act('chief', body.id, 'confirm', { contentStamp: held.contentStamp })).status).toBe(403);
    expect((await s.act('w1', body.id, 'confirm', { contentStamp: held.contentStamp })).body.state).toBe('submitted');
    expect((await s.task(task.id)).status).toBe('done');
    expect((await s.history(task.id)).slice(-4)).toEqual(['report_received', 'report_held', 'report_confirmed', 'complete']);
  });

  it('смена одного подъезда тоже замечается', async () => {
    const task = await s.assigned();
    const changed = await edit(task.id, { address: { ...task.address, entrance: '3' } });
    expect(changed.body).toMatchObject({ address: { entrance: '3' }, version: task.version + 1 });
    expect((await s.send('w1', task.id, s.input(task))).body.changes).toEqual([{ field: 'entrance', from: '1', to: '3' }]);
  });

  it('заявку изменили ещё раз, пока работник подтверждал: старое подтверждение не проходит', async () => {
    const task = await s.assigned();
    await edit(task.id, { address: { ...task.address, premise: '7' } });
    const body = s.input(task);
    const first = (await s.send('w1', task.id, body)).body;
    await edit(task.id, { address: { ...task.address, premise: '8' } });
    expect(await s.act('w1', body.id, 'confirm', { contentStamp: first.contentStamp })).toMatchObject({ status: 409, body: { code: 'task_changed_again' } });
    expect((await s.task(task.id)).status).toBe('assigned');
    const fresh = (await s.call('w1', 'GET', `/task-reports/${body.id}`)).body;
    expect(fresh).toMatchObject({ state: 'awaiting_worker', changes: [{ field: 'premise', from: '5', to: '8' }] });
    expect((await s.act('w1', body.id, 'confirm', { contentStamp: fresh.contentStamp })).body.state).toBe('submitted');
  });

  it('«Сделал другое» — на разбор; принятие заявку не закрывает, просьба закрыть — отказ', async () => {
    const task = await s.assigned();
    await edit(task.id, { address: { ...task.address, premise: '7' } });
    const body = s.input(task);
    const held = (await s.send('w1', task.id, body)).body;
    const other = await s.act('w1', body.id, 'confirm', { contentStamp: held.contentStamp, otherWork: 'Сделал в кв. 5, как было' });
    expect(other.body).toMatchObject({ state: 'awaiting_review', holdReason: 'other_work', otherWork: 'Сделал в кв. 5, как было' });
    expect(await s.act('chief', body.id, 'accept', { currentWork: 'close' })).toMatchObject({ status: 409, body: { code: 'other_work_never_closes' } });
    expect((await s.act('chief', body.id, 'accept')).body.state).toBe('accepted');
    expect(await s.task(task.id)).toMatchObject({ status: 'assigned', assigneeId: s.world.w1 });
  });
});
