import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { bootstrapOrganization, listOrganizations } from '../index.ts';

let t: TestDb;
beforeAll(async () => {
  if (url) t = await setupDb();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('новая организация командой', () => {
  it('учёткой программы: администратор входит с временным паролем, служба по умолчанию есть', async () => {
    const login = t.api.login('boss');
    const r = await bootstrapOrganization(t.appPool, { name: 'Тест организация', adminName: 'Тест Админ', adminLogin: login });
    const s = await t.api.raw('POST', '/auth/login', { login, password: r.temporaryPassword, client: 'web' });
    expect(s.status).toBe(200);
    expect(s.body.mustChangePassword).toBe(true);
    const changed = await t.api.raw('POST', '/auth/password', { currentPassword: r.temporaryPassword, newPassword: PASSWORD }, s.body.token);
    expect(changed.status).toBe(204);
    const services = await t.api.raw('GET', '/services', undefined, s.body.token);
    expect(services.status).toBe(200);
    const list = services.body.items ?? services.body;
    expect(list).toEqual([expect.objectContaining({ id: r.serviceId, isDefault: true, title: 'Диспетчерская' })]);
    expect((await listOrganizations(t.appPool)).map((o) => o.id)).toContain(r.orgId);
  });

  it('занятый логин — организация не создаётся', async () => {
    const login = t.api.login('twice');
    await bootstrapOrganization(t.appPool, { name: 'Тест первая', adminName: 'Тест А', adminLogin: login });
    const before = (await listOrganizations(t.appPool)).length;
    await expect(bootstrapOrganization(t.appPool, { name: 'Тест вторая', adminName: 'Тест Б', adminLogin: login })).rejects.toThrow();
    expect((await listOrganizations(t.appPool)).length).toBe(before);
  });

  it('неверный логин отклоняется до записи', async () => {
    await expect(bootstrapOrganization(t.appPool, { name: 'Тест', adminName: 'Тест', adminLogin: 'Плохой Логин' })).rejects.toThrow(/Логин/);
  });
});
