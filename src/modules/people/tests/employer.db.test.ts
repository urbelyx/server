import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const partner = async (who: string, title: string) => (await call(who, 'POST', '/partners', { title, kinds: ['maintenance'] })).body.id;

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  ids.org = await seedOrg(t, 'Тест оформление');
  ids.s1 = (await call('admin', 'POST', '/services', { title: 'Служба 1', deliveryMode: 'on_duty' })).body.id;
  const chief = await call('admin', 'POST', '/people', { name: 'Тест Начальник', roles: ['chief'], memberships: [{ serviceId: ids.s1, position: 'chief' }] });
  await t.api.enroll('admin', chief.body.id, 'chief');
  ids.a = await partner('admin', 'Пример-Сервис');
  ids.b = await partner('admin', 'Пример-Архив');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('где сотрудник оформлен', () => {
  it('отметка ставится при оформлении, видна в карточке и списке, роли и службы те же', async () => {
    const input = { name: 'Тест Исп', roles: ['worker'], memberships: [{ serviceId: ids.s1, position: 'worker' }], employerId: ids.a };
    const made = await call('admin', 'POST', '/people', input);
    expect(made.status).toBe(201);
    ids.w = made.body.id;
    expect(made.body).toMatchObject({ employer: { id: ids.a, title: 'Пример-Сервис' }, memberships: input.memberships });
    const list = (await call('chief', 'GET', '/people')).body.items;
    expect(list.find((p: { id: string }) => p.id === ids.w).employer.title).toBe('Пример-Сервис');
    expect(list.find((p: { name: string }) => p.name === 'Тест Начальник').employer).toBeNull();
  });

  it('начальник меняет телефон, но не отметку; прежнее значение в его запросе не мешает', async () => {
    expect((await call('chief', 'PATCH', `/people/${ids.w}`, { employerId: null })).status).toBe(403);
    const same = await call('chief', 'PATCH', `/people/${ids.w}`, { phone: '+7 900 000-00-01', employerId: ids.a });
    expect(same.body).toMatchObject({ phone: '+7 900 000-00-01', employer: { id: ids.a } });
  });

  it('чужая и архивная организация не подходят; прежняя после архива остаётся видна', async () => {
    const other = '00000000-0000-4000-8000-000000000001'; // в нашем справочнике её нет
    expect((await call('admin', 'PATCH', `/people/${ids.w}`, { employerId: other })).status).toBe(400);
    await call('admin', 'PATCH', `/partners/${ids.b}`, { active: false });
    expect((await call('admin', 'PATCH', `/people/${ids.w}`, { employerId: ids.b })).body.code).toBe('employer_archived');
    await call('admin', 'PATCH', `/partners/${ids.a}`, { active: false });
    const p = await call('admin', 'PATCH', `/people/${ids.w}`, { name: 'Тест Новое', employerId: ids.a });
    expect(p.body).toMatchObject({ name: 'Тест Новое', employer: { title: 'Пример-Сервис' } });
  });

  it('снять отметку можно без основания; в журнале нет названия организации', async () => {
    expect((await call('admin', 'PATCH', `/people/${ids.w}`, { employerId: null })).body.employer).toBeNull();
    const log = JSON.stringify((await call('admin', 'GET', '/journal?limit=100')).body.items.filter((x: { action: string }) => x.action === 'people.updated'));
    expect(log).toContain('employerId');
    expect(log).not.toContain('Пример-Сервис');
  });
});

