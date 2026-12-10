import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { as, seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let org: string;
const ids: Record<string, string> = {};

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await t.app.inject({ method: method as 'GET', url: path, headers: as(org, who), payload: body as object });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  org = await seedOrg(t.admin, 'Тест люди');
  const svc = async (title: string) => (await call('admin', 'POST', '/services', { title, deliveryMode: 'on_duty' })).body.id;
  ids.s1 = await svc('Служба 1');
  ids.s2 = await svc('Служба 2');
  const chief = await call('admin', 'POST', '/people', {
    name: 'Тест Начальник', loginSubject: 'chief', roles: ['chief'], memberships: [{ serviceId: ids.s1, position: 'chief' }],
  });
  ids.chief = chief.body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('сотрудники, службы и дежурства на настоящей базе', () => {

  it('без входа — 401, вход неизвестным — 401', async () => {
    expect((await t.app.inject('/people')).statusCode).toBe(401);
    expect((await call('nobody', 'GET', '/people')).status).toBe(401);
  });

  it('/me отдаёт роли сотрудника из базы', async () => {
    const me = await call('chief', 'GET', '/me');
    expect(me.body).toMatchObject({ userId: ids.chief, roles: ['chief'] });
  });

  it('неизвестная роль — 400', async () => {
    expect((await call('admin', 'POST', '/people', { name: 'Тест', roles: ['king'] })).status).toBe(400);
  });

  it('начальник добавляет людей только в свою службу', async () => {
    const own = await call('chief', 'POST', '/people', {
      name: 'Тест Исп', loginSubject: 'w1', roles: ['worker'], memberships: [{ serviceId: ids.s1, position: 'worker' }],
    });
    expect(own.status).toBe(201);
    ids.w1 = own.body.id;
    const other = await call('chief', 'POST', '/people', {
      name: 'Тест Чужой', roles: ['worker'], memberships: [{ serviceId: ids.s2, position: 'worker' }],
    });
    expect(other.status).toBe(403);
  });

  it('смены: только сотрудник службы, не длиннее 7 суток, исполнитель ставить не может', async () => {
    const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
    const ok = await call('chief', 'POST', `/services/${ids.s1}/duty`, { personId: ids.w1, startsAt: at(-1), endsAt: at(8) });
    expect(ok.status).toBe(201);
    ids.shift = ok.body.id;
    expect((await call('chief', 'POST', `/services/${ids.s1}/duty`, { personId: ids.w1, startsAt: at(0), endsAt: at(200) })).status).toBe(400);
    expect((await call('admin', 'POST', `/services/${ids.s2}/duty`, { personId: ids.w1, startsAt: at(0), endsAt: at(1) })).status).toBe(409);
    expect((await call('chief', 'POST', `/services/${ids.s2}/duty`, { personId: ids.w1, startsAt: at(0), endsAt: at(1) })).status).toBe(404);
    expect((await call('w1', 'POST', `/services/${ids.s1}/duty`, { personId: ids.w1, startsAt: at(0), endsAt: at(1) })).status).toBe(403);
    const now = await call('w1', 'GET', `/services/${ids.s1}/duty/now`);
    expect(now.body.items.map((s: { personId: string }) => s.personId)).toEqual([ids.w1]);
  });

});

describe.skipIf(!url)('сотрудники: смены, служба по умолчанию, журнал', () => {
  it('из службы со сменами убрать нельзя, после удаления смены — можно', async () => {
    expect((await call('chief', 'PATCH', `/people/${ids.w1}`, { memberships: [] })).status).toBe(409);
    expect((await call('chief', 'DELETE', `/services/${ids.s1}/duty/${ids.shift}`)).status).toBe(204);
    const res = await call('chief', 'PATCH', `/people/${ids.w1}`, { memberships: [], active: false });
    expect(res.body).toMatchObject({ memberships: [], active: false });
  });

  it('служба по умолчанию в организации одна', async () => {
    await call('admin', 'PATCH', `/services/${ids.s1}`, { isDefault: true });
    await call('admin', 'PATCH', `/services/${ids.s2}`, { isDefault: true });
    const list = (await call('admin', 'GET', '/services')).body.items;
    expect(list.filter((s: { isDefault: boolean }) => s.isDefault).map((s: { id: string }) => s.id)).toEqual([ids.s2]);
  });

  it('действия пишутся в журнал без значений полей', async () => {
    const { rows } = await t.admin.query(`select action, details from audit.journal where org_id = $1 and action = 'people.updated'`, [org]);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('Тест');
  });
});
