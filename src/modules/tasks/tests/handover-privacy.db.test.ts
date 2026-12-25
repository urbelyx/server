// Заявку передали другой службе: прежний исполнитель дописывает отчёт, но данных жителя больше не получает ни по одному пути.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runPushFor, type Sender } from '../../push/index.ts';
import { runSignalsFor } from '../../signals/index.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const SECRET = /Выдуманная|Петрова|9990001122|стояк|кв\. 7|"7"/;
const sent: Record<string, string>[] = [];
const sender: Sender = { send: async (m) => (m.token.startsWith('hp.') && sent.push(m.data), { ok: true }) };
const push = async () => { await runPushFor(t.appPool, orgId, sender, { warn: () => undefined }); await runSignalsFor(t.appPool, orgId, sender, { warn: () => undefined }); };
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

/** Запрос с ключом операции — так отправляет приложение, в том числе после связи. */
async function keyed(path: string, key: string, body: object, who = 'worker') {
  const token = (t.api as unknown as { tokens: Map<string, string> }).tokens.get(who);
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
  orgId = await seedOrg(t, 'Тест данные жителя');
  for (const k of ['a', 'b']) ids[k] = (await call('admin', 'POST', '/services', { title: `Участок ${k}`, deliveryMode: 'manual', isDefault: k === 'a' })).body.id;
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'hp', title: 'Течь', dueMinutes: 600, serviceId: ids.a })).body.id;
  await person('dispatcher', ['dispatcher']);
  await person('worker', ['worker'], 'a', 'worker');
  await person('next', ['worker'], 'b', 'worker');
  await person('chief', ['chief'], 'b', 'chief');
  await person('asker', ['chief'], 'a', 'chief');
  await call('worker', 'PUT', '/me/device', { provider: 'fcm', token: `hp.worker-token-${'a'.repeat(20)}` });
});
afterAll(async () => {
  await t?.admin.query(`delete from core.push_devices where token like 'hp.%'`);
  await t?.close();
});

const created = async (): Promise<{ id: string; number: number }> => (await call('dispatcher', 'POST', '/tasks', {
  workTypeId: ids.wt, title: 'Течь у Петрова', description: 'Петрова, тел. 9990001122, течёт стояк',
  address: { text: 'ул. Выдуманная, 5', premise: '7' }, applicantPhone: '+79990001122',
})).body;

/** Исполнитель начал работу, заявку передали и назначили другому. */
async function moved(before?: (id: string) => Promise<unknown>) {
  const task = await created();
  await call('dispatcher', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.worker });
  await before?.(task.id);
  expect((await call('dispatcher', 'POST', `/tasks/${task.id}/transfer`, { serviceId: ids.b, reason: 'Их дом' })).status).toBe(200);
  expect((await call('dispatcher', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.next })).status).toBe(200);
  return task;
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

  it('ответ на просьбу о передаче: текст заявки с ключом не хранится, ушедший из службы его повтором не получит', async () => {
    const task = await created();
    const h = (await call('asker', 'POST', `/tasks/${task.id}/handovers`, { serviceId: ids.b, reason: 'Их дом' })).body;
    const key = `key-${randomUUID()}`;
    const decline = () => keyed(`/handovers/${h.id}/decline`, key, { reason: 'Не наш' }, 'chief');
    await call('chief', 'GET', '/me');
    expect((await decline()).text).toMatch(SECRET);
    expect((await decline()).text).toMatch(SECRET);
    const stored = await t.admin.query(`select response from core.operation_keys where key = $1`, [key]);
    expect(JSON.stringify(stored.rows)).not.toMatch(SECRET);
    await t.admin.query(`delete from core.service_members where person_id = $1`, [ids.chief]);
    const again = await decline();
    expect([again.status, again.body.state]).toEqual([200, 'dispute']);
    expect(again.text).not.toMatch(SECRET);
  });
});
