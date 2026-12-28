import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

async function person(by: string, name: string, roles: string[], memberships: object[]) {
  const id = (await call(by, 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll(by, id, name);
  return id;
}

async function seed() {
  const svc = async (title: string, deliveryMode: string, isDefault = false) =>
    (await call('admin', 'POST', '/services', { title, deliveryMode, isDefault })).body.id as string;
  ids.emergency = await svc('Аварийная', 'on_duty', true);
  ids.zheu = await svc('ЖЭУ 1', 'via_master');
  ids.a = await person('admin', 'worker-a', ['worker'], [{ serviceId: ids.emergency, position: 'worker' }]);
  ids.b = await person('admin', 'worker-b', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  ids.m = await person('admin', 'master', ['master'], [{ serviceId: ids.zheu, position: 'master' }]);
  await person('admin', 'dispatcher', ['dispatcher'], []);
  await person('admin', 'director', ['director'], []);
  await person('admin', 'chief-e', ['chief'], [{ serviceId: ids.emergency, position: 'chief' }]);
  await person('admin', 'chief-z', ['chief'], [{ serviceId: ids.zheu, position: 'chief' }]);
  ids.both = await person('admin', 'worker-chief', ['worker', 'chief'], [{ serviceId: ids.zheu, position: 'chief' }]);
  const hour = 3600_000;
  const shift = { personId: ids.a, startsAt: new Date(Date.now() - hour).toISOString(), endsAt: new Date(Date.now() + hour).toISOString() };
  expect((await call('admin', 'POST', `/services/${ids.emergency}/duty`, shift)).status).toBe(201);
  const wt = async (code: string, serviceId?: string) =>
    (await call('admin', 'POST', '/work-types', { code, title: code, dueMinutes: 120, serviceId })).body.id as string;
  ids.leak = await wt('leak');
  ids.lamp = await wt('lamp', ids.zheu);
}

const newTask = (workTypeId: string | undefined) => ({ workTypeId, title: 'Течь', address: { text: 'ул. Выдуманная, 1' } });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест задачи');
  await seed();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('задачи на настоящей базе', () => {
  it('аварийная: сразу дежурному, он выполняет, начальник закрывает, директор только видит', async () => {
    const created = await call('dispatcher', 'POST', '/tasks', newTask(ids.leak));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ serviceId: ids.emergency, status: 'assigned', assigneeId: ids.a });
    const id = created.body.id;
    expect((await call('worker-a', 'POST', `/tasks/${id}/start`)).body.status).toBe('in_progress');
    expect((await call('worker-a', 'POST', `/tasks/${id}/complete`, { note: 'Заменил' })).body.status).toBe('done');
    expect((await call('worker-a', 'POST', `/tasks/${id}/confirm`)).status).toBe(403);
    expect((await call('director', 'GET', `/tasks/${id}`)).body.status).toBe('done');
    expect((await call('director', 'POST', `/tasks/${id}/confirm`)).status).toBe(403);
    expect((await call('director', 'POST', `/tasks/${id}/return`, { reason: 'Проверить' })).status).toBe(403);
    const closed = await call('chief-e', 'POST', `/tasks/${id}/confirm`);
    expect(closed.body).toMatchObject({ status: 'closed', resultNote: 'Заменил' });
    expect(closed.body.closedAt).toBeTruthy();
  });

  it('ЖЭУ: в очередь службы, мастер назначает исполнителя своей службы', async () => {
    const { body } = await call('dispatcher', 'POST', '/tasks', newTask(ids.lamp));
    expect(body).toMatchObject({ serviceId: ids.zheu, status: 'new', assigneeId: null, needsAttention: false });
    expect((await call('master', 'POST', `/tasks/${body.id}/assign`, { assigneeId: ids.a })).status).toBe(409);
    const assigned = await call('master', 'POST', `/tasks/${body.id}/assign`, { assigneeId: ids.b });
    expect(assigned.body).toMatchObject({ status: 'assigned', assigneeId: ids.b });
  });

  it('исполнитель видит только свои задачи, мастер — только своей службы', async () => {
    const mine = await call('worker-b', 'GET', '/tasks');
    expect(mine.body.items.every((x: { assigneeId: string }) => x.assigneeId === ids.b)).toBe(true);
    const master = await call('master', 'GET', '/tasks');
    expect(master.body.items.every((x: { serviceId: string }) => x.serviceId === ids.zheu)).toBe(true);
    const foreign = (await call('dispatcher', 'GET', '/tasks?limit=200')).body.items.find(
      (x: { serviceId: string }) => x.serviceId === ids.emergency,
    );
    expect((await call('master', 'GET', `/tasks/${foreign.id}`)).status).toBe(404);
  });

  it('нет дежурного — задача ждёт человека', async () => {
    await t.admin.query(`delete from core.duty_shifts where service_id = $1`, [ids.emergency]);
    const { body } = await call('dispatcher', 'POST', '/tasks', newTask(ids.leak));
    expect(body).toMatchObject({ status: 'new', needsAttention: true, attentionReason: 'no_one_on_duty' });
    const list = await call('dispatcher', 'GET', '/tasks?needsAttention=true');
    expect(list.body.items.map((x: { id: string }) => x.id)).toContain(body.id);
  });
});

describe.skipIf(!url)('задачи: списки, чужая организация, проверка данных', () => {
  it('список листается метками продолжения без повторов', async () => {
    const first = await call('dispatcher', 'GET', '/tasks?limit=2');
    expect(first.body.items).toHaveLength(2);
    const second = await call('dispatcher', 'GET', `/tasks?limit=2&cursor=${first.body.nextCursor}`);
    const all = [...first.body.items, ...second.body.items].map((x: { id: string }) => x.id);
    expect(new Set(all).size).toBe(all.length);
  });

  it('другая организация не видит задачи', async () => {
    await seedOrg(t, 'Тест чужая', 'admin2');
    const anyTask = (await call('dispatcher', 'GET', '/tasks')).body.items[0];
    expect((await call('admin2', 'GET', '/tasks')).status).toBe(403);
    await person('admin2', 'dispatcher2', ['dispatcher'], []);
    expect((await call('dispatcher2', 'GET', `/tasks/${anyTask.id}`)).status).toBe(404);
    expect((await call('dispatcher2', 'GET', '/tasks')).body.items).toEqual([]);
  });

  it('неверные данные — 400 по форме из договора', async () => {
    expect((await call('dispatcher', 'POST', '/tasks', { title: 'без вида работ' })).status).toBe(400);
    expect((await call('dispatcher', 'GET', '/tasks/not-a-uuid')).status).toBe(400);
  });
});

describe.skipIf(!url)('приёмка: директор только смотрит, свою работу не принимает никто', () => {
  it('директор не отменяет задачу', async () => {
    const { body } = await call('dispatcher', 'POST', '/tasks', newTask(ids.lamp));
    expect((await call('director', 'POST', `/tasks/${body.id}/cancel`, { reason: 'Не нужно' })).status).toBe(403);
    expect((await call('dispatcher', 'GET', `/tasks/${body.id}`)).body.status).toBe('new');
  });

  it('свою работу принять нельзя: ни исполнителю, ни тому, кто отметил её за исполнителя', async () => {
    const make = async (assigneeId: string, by: string) => {
      const { body } = await call('dispatcher', 'POST', '/tasks', newTask(ids.lamp));
      await call('master', 'POST', `/tasks/${body.id}/assign`, { assigneeId });
      expect((await call(by, 'POST', `/tasks/${body.id}/complete`, { note: 'Готово' })).body.status).toBe('done');
      return body.id as string;
    };
    const own = await make(ids.both!, 'worker-chief');
    const mine = await call('worker-chief', 'POST', `/tasks/${own}/confirm`);
    expect(mine).toMatchObject({ status: 403, body: { code: 'own_work' } });
    expect((await call('worker-chief', 'GET', `/tasks/${own}`)).body.status).toBe('done');
    expect((await call('chief-z', 'POST', `/tasks/${own}/confirm`)).body.status).toBe('closed');

    expect((await call('admin', 'POST', `/services/${ids.zheu}/stand-ins`, { personId: ids.m, kind: 'acceptance', reason: 'Проверка' })).status).toBe(201);
    const forOther = await make(ids.b!, 'master');
    expect(await call('master', 'POST', `/tasks/${forOther}/confirm`)).toMatchObject({ status: 403, body: { code: 'own_work' } });
    expect((await call('chief-z', 'POST', `/tasks/${forOther}/confirm`)).body.status).toBe('closed');
  });
});
