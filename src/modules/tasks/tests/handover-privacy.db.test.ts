// Заявку передали другой службе: прежний исполнитель дописывает отчёт, но данных жителя больше не получает ни по одному пути.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runPush, type Sender } from '../../push/index.ts';
import { runSignals } from '../../signals/index.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const SECRET = /Выдуманная|Петрова|9990001122|стояк|кв\. 7|"7"/;
const sent: Record<string, string>[] = [];
const sender: Sender = { send: async (m) => (m.token.startsWith('hp.') && sent.push(m.data), { ok: true }) };
const push = async () => { await runPush(t.appPool, sender, { warn: () => undefined }); await runSignals(t.appPool, sender, { warn: () => undefined }); };
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

/** Запрос работника с ключом операции — так отправляет приложение, в том числе после связи. */
async function keyed(path: string, key: string, body: object) {
  const token = (t.api as unknown as { tokens: Map<string, string> }).tokens.get('worker');
  const res = await t.api.app.inject({ method: 'POST', url: path, payload: body, headers: { authorization: `Bearer ${token}`, 'idempotency-key': key } });
  return { status: res.statusCode, body: res.json(), text: res.body };
}

async function person(name: string, roles: string[], service?: string, position?: string) {
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships: service ? [{ serviceId: ids[service], position }] : [] })).body.id;
  await t.api.enroll('admin', ids[name], name);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест данные жителя');
  for (const k of ['a', 'b']) ids[k] = (await call('admin', 'POST', '/services', { title: `Участок ${k}`, deliveryMode: 'manual', isDefault: k === 'a' })).body.id;
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'hp', title: 'Течь', dueMinutes: 600, serviceId: ids.a })).body.id;
  await person('dispatcher', ['dispatcher']);
  await person('worker', ['worker'], 'a', 'worker');
  await person('next', ['worker'], 'b', 'worker');
  await call('worker', 'PUT', '/me/device', { provider: 'fcm', token: `hp.worker-token-${'a'.repeat(20)}` });
});
afterAll(async () => {
  await t?.admin.query(`delete from core.push_devices where token like 'hp.%'`);
  await t?.close();
});

/** Исполнитель начал работу, заявку передали и назначили другому. */
async function moved(before?: (id: string) => Promise<unknown>) {
  const task = (await call('dispatcher', 'POST', '/tasks', {
    workTypeId: ids.wt, title: 'Течь у Петрова', description: 'Петрова, тел. 9990001122, течёт стояк',
    address: { text: 'ул. Выдуманная, 5', premise: '7' }, applicantPhone: '+79990001122',
  })).body;
  await call('dispatcher', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.worker });
  await before?.(task.id);
  expect((await call('dispatcher', 'POST', `/tasks/${task.id}/transfer`, { serviceId: ids.b, reason: 'Их дом' })).status).toBe(200);
  expect((await call('dispatcher', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.next })).status).toBe(200);
  return task as { id: string; number: number };
}

describe.skipIf(!url)('прежний исполнитель после передачи', () => {
  it('дописал отчёт: в ответе, карточке, истории, списках, поиске и сигналах данных жителя нет', async () => {
    const task = await moved((id) => call('worker', 'POST', `/tasks/${id}/start`));
    const note = await call('worker', 'POST', `/tasks/${task.id}/notes`, { text: 'Перекрыл воду' });
    expect(note).toMatchObject({ status: 201, body: { text: 'Перекрыл воду' } });
    const now = new Date().toISOString();
    const report = await call('worker', 'POST', `/tasks/${task.id}/reports`, { id: randomUUID(), text: 'Сделал', photoIds: [], performedAt: now, composedAt: now, sentAt: now });
    expect(report.status).toBe(201);
    const seen = [note, report, await call('worker', 'GET', `/task-reports/${report.body.id}`)];
    for (const part of ['', '/notes', '/history', '/photos', '/reports']) {
      const res = await call('worker', 'GET', `/tasks/${task.id}${part}`);
      expect([part, res.status, res.body.code]).toEqual([part, 404, 'task_transferred']);
      seen.push(res);
    }
    for (const path of ['/tasks', '/tasks?available=true', `/tasks?q=${task.number}`, `/tasks?q=${encodeURIComponent('Выдуманная')}`, '/signals', '/signals?scope=all', '/task-reports?mine=true', '/me/offers']) {
      const res = await call('worker', 'GET', path);
      expect([path, res.status]).toEqual([path, 200]);
      seen.push(res);
    }
    for (const res of seen) expect(JSON.stringify(res.body)).not.toMatch(SECRET);
  });

  it('уведомления — только номер и вид работ', async () => {
    sent.length = 0;
    await moved((id) => call('worker', 'POST', `/tasks/${id}/start`));
    await push();
    expect(sent.length).toBeGreaterThan(0);
    expect(JSON.stringify(sent)).not.toMatch(SECRET);
  });

  it('повтор прежней отправки с тем же ключом данных жителя не возвращает', async () => {
    const key = `key-${randomUUID()}`;
    const task = await moved(async (id) => expect((await keyed(`/tasks/${id}/start`, key, {})).text).toMatch(SECRET));
    const again = await keyed(`/tasks/${task.id}/start`, key, {});
    expect(again.text).not.toMatch(SECRET);
  });
});
