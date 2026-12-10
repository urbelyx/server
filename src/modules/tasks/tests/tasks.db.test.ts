import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { as, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let org: string;
const ids: Record<string, string> = {};

async function call(who: string, method: string, path: string, body?: unknown, orgId = org) {
  const res = await t.app.inject({ method: method as 'GET', url: path, headers: as(orgId, who), payload: body as object });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

async function seed() {
  const svc = async (title: string, deliveryMode: string, isDefault = false) =>
    (await call('admin', 'POST', '/services', { title, deliveryMode, isDefault })).body.id as string;
  ids.emergency = await svc('Аварийная', 'on_duty', true);
  ids.zheu = await svc('ЖЭУ 1', 'via_master');
  const person = async (subject: string, roles: string[], memberships: object[]) =>
    (await call('admin', 'POST', '/people', { name: `Тест ${subject}`, loginSubject: subject, roles, memberships })).body.id as string;
  ids.a = await person('worker-a', ['worker'], [{ serviceId: ids.emergency, position: 'worker' }]);
  ids.b = await person('worker-b', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  ids.m = await person('master', ['master'], [{ serviceId: ids.zheu, position: 'master' }]);
  await person('dispatcher', ['dispatcher'], []);
  await person('director', ['director'], []);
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
  org = await seedOrg(t.admin, 'Тест задачи');
  await seed();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('задачи на настоящей базе', () => {

  it('аварийная: сразу дежурному, он выполняет, директор закрывает', async () => {
    const created = await call('dispatcher', 'POST', '/tasks', newTask(ids.leak));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ serviceId: ids.emergency, status: 'assigned', assigneeId: ids.a });
    const id = created.body.id;
    expect((await call('worker-a', 'POST', `/tasks/${id}/start`)).body.status).toBe('in_progress');
    expect((await call('worker-a', 'POST', `/tasks/${id}/complete`, { note: 'Заменил' })).body.status).toBe('done');
    expect((await call('worker-a', 'POST', `/tasks/${id}/confirm`)).status).toBe(403);
    const closed = await call('director', 'POST', `/tasks/${id}/confirm`);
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
    const other = await seedOrg(t.admin, 'Тест чужая');
    const anyTask = (await call('dispatcher', 'GET', '/tasks')).body.items[0];
    expect((await call('admin', 'GET', '/tasks', undefined, other)).status).toBe(403);
    await t.admin.query(
      `insert into core.people (org_id, name, login_subject, roles) values ($1, 'Тест Д2', 'dispatcher', '{dispatcher}')`,
      [other],
    );
    expect((await call('dispatcher', 'GET', `/tasks/${anyTask.id}`, undefined, other)).status).toBe(404);
    expect((await call('dispatcher', 'GET', '/tasks', undefined, other)).body.items).toEqual([]);
  });

  it('неверные данные — 400 по форме из договора', async () => {
    expect((await call('dispatcher', 'POST', '/tasks', { title: 'без вида работ' })).status).toBe(400);
    expect((await call('dispatcher', 'GET', '/tasks/not-a-uuid')).status).toBe(400);
  });
});
