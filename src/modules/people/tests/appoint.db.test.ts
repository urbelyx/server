// Кто выдаёт роли: администратор, ответственный за сотрудников, начальник. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const patch = (who: string, name: string, body: object) => call(who, 'PATCH', `/people/${ids[name]}`, body);
const creds = (who: string, name: string) => call(who, 'PUT', `/people/${ids[name]}/credentials`, { login: t.api.login(name), temporaryPassword: 'temporary-pass-2' });
const reason = 'Приказ (проверка)';

async function person(name: string, roles: string[], position?: string) {
  const memberships = position ? [{ serviceId: ids.svc, position }] : [];
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', ids[name], name);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест роли');
  ids.admin = (await call('admin', 'GET', '/me')).body.userId;
  ids.svc = (await call('admin', 'POST', '/services', { title: 'Участок', deliveryMode: 'manual', isDefault: true })).body.id;
  ids.svc2 = (await call('admin', 'POST', '/services', { title: 'Другой', deliveryMode: 'manual' })).body.id;
  await person('hr', ['personnel']);
  await person('hr2', ['personnel']);
  await person('director', ['director']);
  await person('chief', ['chief'], 'chief');
  await person('worker', ['worker'], 'worker');
  await person('admin-here', ['admin'], 'worker');
  await person('disp-here', ['dispatcher'], 'worker');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('роли сотрудников', () => {
  it('начальник не меняет роли, службы и активность, но ведёт телефон и вход своего работника', async () => {
    for (const body of [{ roles: ['master'] }, { active: false }, { memberships: [] }]) {
      expect((await patch('chief', 'worker', { ...body, reason })).status).toBe(403);
    }
    expect((await patch('chief', 'chief', { roles: ['admin'], reason })).status).toBe(403);
    expect((await call('chief', 'POST', '/people', { name: 'Тест Новый', roles: ['worker'], memberships: [{ serviceId: ids.svc, position: 'worker' }] })).status).toBe(403);
    expect((await patch('chief', 'worker', { name: 'Тест Работник', roles: ['worker'] })).status).toBe(200);
    expect((await creds('chief', 'worker')).status).toBe(204);
  });

  it('начальник не трогает вход тех, у кого права шире службы', async () => {
    for (const name of ['admin-here', 'disp-here', 'chief']) {
      expect((await creds('chief', name)).body.code).toBe('privileged_person');
      expect((await call('chief', 'DELETE', `/people/${ids[name]}/sessions`)).status).toBe(403);
    }
  });

  it('директор сотрудников не ведёт', async () => {
    expect((await patch('director', 'director', { roles: ['admin'], reason })).status).toBe(403);
    expect((await creds('director', 'worker')).status).toBe(403);
  });

  it('ответственный даёт рабочие роли и переводит с основанием, особые роли — нет', async () => {
    expect((await patch('hr', 'worker', { roles: ['master'] })).body.code).toBe('reason_required');
    const moved = await patch('hr', 'worker', { roles: ['master'], memberships: [{ serviceId: ids.svc2, position: 'master' }], reason });
    expect(moved.body).toMatchObject({ roles: ['master'], memberships: [{ serviceId: ids.svc2, position: 'master' }] });
    for (const role of ['admin', 'director', 'personnel', 'agent']) {
      expect((await patch('hr', 'worker', { roles: [role], reason })).body.code).toBe('privileged_role');
      expect((await call('hr', 'POST', '/people', { name: 'Тест Х', roles: [role] })).body.code).toBe('privileged_role');
    }
    for (const name of ['admin', 'director', 'hr2']) {
      expect((await patch('hr', name, { roles: ['worker'], reason })).body.code).toBe('privileged_person');
      expect((await creds('hr', name)).body.code).toBe('privileged_person');
    }
  });

  it('себе права не меняет никто, даже администратор; ответственных назначает он', async () => {
    expect((await patch('admin', 'admin', { roles: ['admin', 'chief'], reason })).body.code).toBe('own_rights');
    expect((await patch('admin', 'worker', { roles: ['personnel'], reason })).status).toBe(200);
  });

  it('в журнале — прежние и новые роли, автор и основание', async () => {
    const items = (await call('admin', 'GET', `/journal?action=people.updated&objectId=${ids.worker}`)).body.items;
    expect(items[0]).toMatchObject({ actorId: ids.admin, details: { before: { roles: ['master'] }, after: { roles: ['personnel'] }, reason } });
  });
});
