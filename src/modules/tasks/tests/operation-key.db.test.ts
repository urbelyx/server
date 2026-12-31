import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

/** Запрос с ключом операции (заголовок Idempotency-Key). */
async function withKey(who: string, path: string, key: string, body?: unknown) {
  await t.api.call(who, 'GET', '/me');
  const token = (t.api as unknown as { tokens: Map<string, string> }).tokens.get(who);
  const res = await t.api.app.inject({
    method: 'POST', url: path, payload: body as object,
    headers: { authorization: `Bearer ${token}`, 'idempotency-key': key },
  });
  return { status: res.statusCode, body: res.json() };
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест ключ операции');
  ids.zheu = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual' })).body.id;
  await person('worker', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  await person('dispatcher', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'pipe', title: 'Течь', dueMinutes: 120, serviceId: ids.zheu })).body.id;
});
afterAll(async () => t?.close());

const create = async (text: string) =>
  (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text } })).body;

describe.skipIf(!url)('ключ операции', () => {
  it('повтор не создаёт вторую задачу, чужое действие с ключом — 409', async () => {
    const body = { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Повтор, 11' } };
    const first = await withKey('dispatcher', '/tasks', 'key-repeat-0001', body);
    const again = await withKey('dispatcher', '/tasks', 'key-repeat-0001', body);
    expect(first.status).toBe(201);
    expect(again.body.id).toBe(first.body.id);
    const other = await withKey('dispatcher', `/tasks/${first.body.id}/cancel`, 'key-repeat-0001', { reason: 'x' });
    expect(other).toMatchObject({ status: 409, body: { code: 'idempotency_key_reused' } });
  });

  it('другие данные с тем же ключом — 409, новая версия при повторе не мешает', async () => {
    const task = await create('ул. Повтор, 12');
    await call('worker', 'POST', `/tasks/${task.id}/take`);
    const started = (await call('worker', 'POST', `/tasks/${task.id}/start`)).body;
    const path = `/tasks/${task.id}/complete`;
    const first = await withKey('worker', path, 'key-content-0001', { note: 'Заменил кран', expectedVersion: started.version });
    expect(first).toMatchObject({ status: 200, body: { status: 'done' } });
    // Ответ потерялся, телефон перечитал заявку и повторил с новой версией.
    const again = await withKey('worker', path, 'key-content-0001', { expectedVersion: first.body.version, note: 'Заменил кран' });
    expect(again).toMatchObject({ status: 200, body: { version: first.body.version } });
    const changed = await withKey('worker', path, 'key-content-0001', { note: 'Кран не менял', expectedVersion: started.version });
    expect(changed).toMatchObject({ status: 409, body: { code: 'idempotency_key_reused' } });
    const notes = (await call('dispatcher', 'GET', `/tasks/${task.id}/notes`)).body.items;
    expect(notes.map((n: { text: string }) => n.text)).toEqual(['Заменил кран']);
  });

  it('запись без отпечатка (до обновления ядра) принимает повтор', async () => {
    const task = await create('ул. Повтор, 13');
    const path = `/tasks/${task.id}/cancel`;
    const first = await withKey('dispatcher', path, 'key-legacy-0001', { reason: 'Ошибка' });
    expect(first.status).toBe(200);
    await t.admin.query(`update core.operation_keys set operation = split_part(operation, '#', 1) where key = 'key-legacy-0001'`);
    expect(await withKey('dispatcher', path, 'key-legacy-0001', { reason: 'Ошибка' })).toMatchObject({ status: 200, body: { id: task.id } });
  });

  it('два одинаковых запроса разом — одна запись, оба с ответом', async () => {
    const task = await create('ул. Повтор, 14');
    await call('worker', 'POST', `/tasks/${task.id}/take`);
    const send = () => withKey('worker', `/tasks/${task.id}/notes`, 'key-parallel-01', { text: 'Жду запчасть' });
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body.id).toBe(a.body.id);
    expect((await call('dispatcher', 'GET', `/tasks/${task.id}/notes`)).body.items).toHaveLength(1);
  });
});

describe.skipIf(!url)('телефон вернулся на связь через дни', () => {
  it('ключ помнится 30 дней: телефон без связи две недели не создаёт вторую задачу', async () => {
    const body = { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Повтор, 30' } };
    const first = await withKey('dispatcher', '/tasks', 'key-days-0001', body);
    await t.admin.query(`update core.operation_keys set created_at = now() - interval '14 days' where key = 'key-days-0001'`);
    await withKey('dispatcher', '/tasks', 'key-days-0002', { ...body, address: { text: 'ул. Повтор, 31' } });
    expect((await withKey('dispatcher', '/tasks', 'key-days-0001', body)).body.id).toBe(first.body.id);
    await t.admin.query(`update core.operation_keys set created_at = now() - interval '31 days' where key = 'key-days-0001'`);
    await withKey('dispatcher', '/tasks', 'key-days-0003', { ...body, address: { text: 'ул. Повтор, 32' } });
    expect((await t.admin.query(`select 1 from core.operation_keys where key = 'key-days-0001'`)).rowCount).toBe(0);
  });

  it('запись, ждавшая связи, хранит, когда её сделали; сбитые часы телефона не мешают', async () => {
    const task = await create('ул. Повтор, 40');
    await call('worker', 'POST', `/tasks/${task.id}/take`);
    const path = `/tasks/${task.id}/notes`;
    // Часы телефона отстают на годы: важна только разница между «записал» и «отправил».
    const late = { text: 'Перекрыл стояк', composedAt: '2020-01-01T10:00:00Z', sentAt: '2020-01-01T12:00:00Z' };
    const first = await withKey('worker', path, 'key-note-0001', late);
    expect(first.status).toBe(201);
    expect(Date.parse(first.body.createdAt) - Date.parse(first.body.writtenAt)).toBe(2 * 3600_000);
    const again = await withKey('worker', path, 'key-note-0001', { ...late, sentAt: '2020-01-01T15:00:00Z' });
    expect(again).toMatchObject({ status: 201, body: { id: first.body.id, writtenAt: first.body.writtenAt } });
    expect((await withKey('worker', path, 'key-note-0002', { text: 'Жду прокладку' })).body.writtenAt).toBeNull();
    const { items } = (await call('worker', 'GET', `/tasks/${task.id}/history`)).body;
    const notes = items.filter((i: { action: string }) => i.action === 'note');
    expect(notes.map((n: { writtenAt?: string }) => n.writtenAt)).toEqual([first.body.writtenAt, undefined]);
  });
});
