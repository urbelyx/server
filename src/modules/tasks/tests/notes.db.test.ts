import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Промежуточные отчёты исполнителя и все отчёты о выполнении (как в старом приложении).
let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест отчётов');
  ids.zheu = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual' })).body.id;
  ids.w = await person('worker', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  await person('other', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  await person('chief', ['chief'], [{ serviceId: ids.zheu, position: 'chief' }]);
  await person('dispatcher', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'pipe', title: 'Течь', dueMinutes: 120, serviceId: ids.zheu })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('отчёты по задаче', () => {
  it('промежуточный отчёт без смены статуса и версии; чужой и не в работе — нельзя', async () => {
    const task = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Первая, 1' } })).body;
    const path = `/tasks/${task.id}/notes`;
    expect((await call('worker', 'POST', path, { text: 'рано' })).status).toBe(404);
    await call('chief', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w });
    expect((await call('other', 'POST', path, { text: 'не моя' })).status).toBe(404);
    const v = (await call('worker', 'GET', `/tasks/${task.id}`)).body.version;
    const r = await call('worker', 'POST', path, { text: 'Перекрыл стояк, жду вентиль' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ kind: 'progress', text: 'Перекрыл стояк, жду вентиль', authorId: ids.w, authorName: 'Тест worker' });
    expect((await call('worker', 'GET', `/tasks/${task.id}`)).body).toMatchObject({ version: v, status: 'assigned' });
    const hist = (await call('chief', 'GET', `/tasks/${task.id}/history`)).body.items;
    expect(hist.at(-1)).toMatchObject({ action: 'note', actorId: ids.w, fromStatus: null, toStatus: null });
    ids.task = task.id;
  });

  it('каждая отметка «выполнено» и каждый возврат сохраняются отдельно', async () => {
    const id = ids.task!;
    const ver = async () => (await call('worker', 'GET', `/tasks/${id}`)).body.version;
    await call('worker', 'POST', `/tasks/${id}/complete`, { note: 'Заменил вентиль', expectedVersion: await ver() });
    await call('chief', 'POST', `/tasks/${id}/return`, { reason: 'Течёт снова' });
    await call('worker', 'POST', `/tasks/${id}/complete`, { note: 'Подтянул соединение' });
    const items = (await call('chief', 'GET', `/tasks/${id}/notes`)).body.items;
    expect(items.map((n: { kind: string; text: string }) => [n.kind, n.text])).toEqual([
      ['progress', 'Перекрыл стояк, жду вентиль'], ['complete', 'Заменил вентиль'],
      ['return', 'Течёт снова'], ['complete', 'Подтянул соединение'],
    ]);
    expect((await call('worker', 'POST', `/tasks/${id}/notes`, { text: 'поздно' })).status).toBe(409);
  });
});
