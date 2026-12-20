import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupDb, url, type TestDb } from '../../../testing/db.ts';
import { addPerson, bootstrapOrganization, resetPassword } from '../index.ts';

let t: TestDb;
let orgId: string;

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = (await bootstrapOrganization(t.appPool, { name: 'Тест сотрудник с сервера', adminName: 'Тест', adminLogin: `${t.api.prefix}.boss` })).orgId;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('сотрудник с сервера (people add)', () => {
  it('заводит сотрудника со службой; вход временным паролем требует смены', async () => {
    const login = `${t.api.prefix}.worker`;
    const r = await addPerson(t.appPool, { orgId, name: 'Тест Работник', login, roles: ['worker'], service: { title: 'Диспетчерская', position: 'worker' } });
    expect(r.serviceId).toBeTruthy();
    const res = await t.api.raw('POST', '/auth/login', { login, password: r.temporaryPassword, client: 'android' });
    expect(res.status).toBe(200);
    expect(res.body.mustChangePassword).toBe(true);
  });

  it('неизвестная роль, чужая служба и занятый логин — отказ', async () => {
    const base = { orgId, name: 'Тест', login: `${t.api.prefix}.x`, roles: ['worker'] };
    await expect(addPerson(t.appPool, { ...base, roles: ['agent'] })).rejects.toThrow(/Роли/);
    await expect(addPerson(t.appPool, { ...base, service: { title: 'Нет такой', position: 'worker' } })).rejects.toThrow(/не найдена/);
    await expect(addPerson(t.appPool, { ...base, login: `${t.api.prefix}.worker` })).rejects.toThrow(/занят/);
  });

  it('reset: новый временный пароль, старый перестаёт подходить; чужая организация — отказ', async () => {
    const login = `${t.api.prefix}.reset`;
    const first = await addPerson(t.appPool, { orgId, name: 'Тест Сброс', login, roles: ['dispatcher'] });
    const r = await resetPassword(t.appPool, orgId, login);
    const signIn = (password: string) => t.api.raw('POST', '/auth/login', { login, password, client: 'web' });
    expect((await signIn(first.temporaryPassword)).status).toBe(401);
    expect((await signIn(r.temporaryPassword)).status).toBe(200);
    await expect(resetPassword(t.appPool, '00000000-0000-4000-8000-000000000000', login)).rejects.toThrow(/не найден/);
  });
});
