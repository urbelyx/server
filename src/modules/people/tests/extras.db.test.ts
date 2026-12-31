import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Сотрудник глазами начальника (договор 0.21.0): не на связи, специальности, передать задачи, проверка уведомлений.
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
  await seedOrg(t, 'Тест сотрудников');
  ids.zheu = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual' })).body.id;
  ids.other = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 2', deliveryMode: 'manual' })).body.id;
  ids.a = await person('a', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  ids.b = await person('b', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  ids.c = await person('c', ['worker'], [{ serviceId: ids.other, position: 'worker' }]);
  await person('chief', ['chief'], [{ serviceId: ids.zheu, position: 'chief' }]);
  await person('dispatcher', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'pipe', title: 'Течь', dueMinutes: 120, serviceId: ids.zheu })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('не на связи и специальности', () => {
  it('«не на связи» видно в карточке и в «Кому отдать» внизу; чужой начальник не может', async () => {
    const r = await call('chief', 'PUT', `/people/${ids.a}/availability`, { availability: 'offline' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ availability: 'offline', specialties: [] });
    expect((await call('chief', 'PUT', `/people/${ids.c}/availability`, { availability: 'offline' })).status).toBe(404);
    const load = (await call('chief', 'GET', `/tasks/workload?serviceId=${ids.zheu}`)).body.items;
    expect(load.at(-1)).toMatchObject({ personId: ids.a, absent: true, offline: true });
    expect(load.find((x: { personId: string }) => x.personId === ids.b)).toMatchObject({ absent: false, offline: false });
    await call('chief', 'PUT', `/people/${ids.a}/availability`, { availability: 'available' });
  });

  it('специальности из справочника, неизвестная — 400', async () => {
    const list = (await call('chief', 'GET', '/people/specialties')).body.items;
    expect(list).toContainEqual({ code: 'plumber', title: 'Сантехник' });
    expect((await call('chief', 'PUT', `/people/${ids.a}/specialties`, { specialties: ['plumber', 'welder'] })).body.specialties)
      .toEqual(['plumber', 'welder']);
    expect((await call('chief', 'PUT', `/people/${ids.a}/specialties`, { specialties: ['astronaut'] })).status).toBe(400);
  });
});

const mine = async (assigneeId = ids.a) => {
  const id = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Первая, 1' } })).body.id;
  await call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId });
  return id as string;
};

describe.skipIf(!url)('передать задачи и проверить уведомления', () => {
  it('выбранные: уходят только они; чужая — в skipped; остальные на месте', async () => {
    const [picked, kept, other] = [await mine(), await mine(), await mine(ids.b)];
    const r = await call('chief', 'POST', `/people/${ids.a}/tasks/reassign`, { targetId: ids.b, taskIds: [picked, other] });
    expect(r.status).toBe(200);
    expect(r.body.moved.map((x: { taskId: string }) => x.taskId)).toEqual([picked]);
    expect(r.body.skipped).toMatchObject([{ taskId: other, reason: 'Задача уже не у этого сотрудника' }]);
    expect((await call('chief', 'GET', `/tasks/${picked}`)).body.assigneeId).toBe(ids.b);
    expect((await call('chief', 'GET', `/tasks/${kept}`)).body.assigneeId).toBe(ids.a);
    await call('chief', 'POST', `/people/${ids.a}/tasks/reassign`, { targetId: ids.b });
  });

  it('все задачи сотрудника уходят другому; в чужую службу — в skipped с причиной', async () => {
    const one = await mine();
    const two = await mine();
    await call('a', 'POST', `/tasks/${two}/start`);
    const bad = await call('chief', 'POST', `/people/${ids.a}/tasks/reassign`, { targetId: ids.c });
    expect(bad.body.moved).toEqual([]);
    expect(bad.body.skipped).toHaveLength(2);
    const r = await call('chief', 'POST', `/people/${ids.a}/tasks/reassign`, { targetId: ids.b });
    expect(r.body.moved.map((x: { taskId: string }) => x.taskId).sort()).toEqual([one, two].sort());
    expect((await call('chief', 'GET', `/tasks/${two}`)).body).toMatchObject({ assigneeId: ids.b, status: 'assigned' });
    expect((await call('a', 'POST', `/people/${ids.b}/tasks/reassign`, { targetId: ids.a })).status).toBe(403);
  });

  it('проверка уведомлений: без телефона — 0 и ничего не ставится', async () => {
    const r = await call('chief', 'POST', `/people/${ids.b}/push-test`);
    expect(r.status).toBe(202);
    expect(r.body).toEqual({ devices: 0 });
  });
});
