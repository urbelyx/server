// Прежний исполнитель сдаёт готовый отчёт, но данных жителя больше не получает (решение владельца 23.12.2026).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type Reply, type TestDb } from '../../../testing/db.ts';
import { Scene, usePhotosDir } from '../../../testing/reports.ts';

usePhotosDir();
let t: TestDb;
let s: Scene;
beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест данных жителя в отчётах');
  s = new Scene(t);
  await s.build();
});
afterAll(async () => t?.close());

const SECRET = /Отчётная|Тайная|"77"|9990001122|Капает|Петрова/;
const post = (who: string, id: string, action: string, body: object) => s.call(who, 'POST', `/tasks/${id}/${action}`, body);
const clean = (r: Reply, status = 200) => {
  expect(r.status).toBe(status);
  expect(JSON.stringify(r.body)).not.toMatch(SECRET);
};

/** Отчёт w1 ждёт его подтверждения: пока не было сети, адрес, квартиру и текст заявки изменили. */
async function changed() {
  const task = await s.assigned();
  const edit = { address: { text: 'ул. Тайная, 9', premise: '77', entrance: '1' }, description: 'Петрова просит срочно' };
  await s.call('disp', 'PATCH', `/tasks/${task.id}`, edit);
  const r = (await s.send('w1', task.id, s.input(task))).body;
  expect(r.state).toBe('awaiting_worker');
  expect(JSON.stringify(r.changes)).toMatch(SECRET);
  return { task, r };
}

/** Заявка вернулась в очередь службы работника: новая, без исполнителя. */
async function backToQueue(id: string) {
  for (const serviceId of [s.world.s2, s.world.s1]) expect((await post('disp', id, 'transfer', { serviceId, reason: 'Уточнили дом' })).status).toBe(200);
  expect(await s.task(id)).toMatchObject({ status: 'new', assigneeId: null, serviceId: s.world.s1 });
}

describe.skipIf(!url)('данные жителя в отчётах прежнего исполнителя', () => {
  it('изменения заявки были видны до передачи и закрыты после неё: отчёт, список, подтверждение', async () => {
    const { task, r } = await changed();
    await post('disp', task.id, 'assign', { assigneeId: s.world.w2 });
    clean(await s.call('w1', 'GET', `/task-reports/${r.id}`));
    clean(await s.call('w1', 'GET', '/task-reports?mine=true'));
    const sent = await s.act('w1', r.id, 'confirm', { contentStamp: r.contentStamp });
    clean(sent);
    expect(sent.body).toMatchObject({ state: 'awaiting_review', holdReason: 'reassigned', text: 'Заменил кран' });
    // Начальник по-прежнему видит, что изменилось: ему решать.
    expect(JSON.stringify((await s.call('chief', 'GET', `/task-reports/${r.id}`)).body.changes)).toMatch(/Тайная/);
  });

  it('заявка вернулась в очередь его службы: пока не взял, отчёт её данных не раскрывает', async () => {
    const { task, r } = await changed();
    await backToQueue(task.id);
    clean(await s.call('w1', 'GET', `/task-reports/${r.id}`));
    clean(await s.call('w1', 'GET', '/task-reports?mine=true'));
    // Коллега, который может её взять, чужой отчёт и снимки до этого не видит.
    expect((await s.call('w2', 'GET', `/task-reports/${r.id}`)).status).toBe(404);
    expect((await s.call('w2', 'GET', `/tasks/${task.id}/reports`)).status).toBe(404);
    await post('w2', task.id, 'take', {});
    expect((await s.call('w2', 'GET', `/tasks/${task.id}/reports`)).body.items).toMatchObject([{ id: r.id }]);
  });

  it('отчёт, подготовленный до передачи, принимается и после возврата заявки в очередь', async () => {
    const task = await s.assigned();
    await backToQueue(task.id);
    const sent = await s.send('w1', task.id, s.input(task, { id: randomUUID() }));
    clean(sent, 201);
    expect(sent.body).toMatchObject({ state: 'awaiting_review', text: 'Заменил кран' });
  });
});
