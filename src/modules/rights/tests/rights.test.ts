import { describe, expect, it } from 'vitest';
import { buildApp } from '../../../app.ts';
import { authorize, grantsForRoles, type Principal } from '../index.ts';

const worker: Principal = { userId: 'u1', orgId: 'o1', name: 'Тест Работник', roles: ['worker'], memberships: [], sessionId: null, mustChangePassword: false };
const asUser = (p: Principal) => buildApp({ authenticate: async () => p });

describe('проверка прав по договору', () => {
  it('без входа закрытый запрос — 401', async () => {
    const res = await buildApp().inject('/me');
    expect(res.statusCode).toBe(401);
    expect(res.json()).toMatchObject({ code: 'unauthorized' });
  });

  it('с входом /me отдаёт роли и права', async () => {
    const res = await asUser(worker).inject('/me');
    expect(res.statusCode).toBe(200);
    expect(res.json().grants).toContainEqual({ permission: 'tasks.view', scope: 'own' });
  });

  it('нет нужного права — 403', () => {
    const op = { operationId: 'x', method: 'GET', path: '/x', permission: 'settings.manage', public: false };
    expect(authorize(worker, op)).toMatchObject({ ok: false, status: 403 });
  });

  it('запроса нет в договоре — отказ', () => {
    expect(authorize(worker, undefined)).toMatchObject({ ok: false, code: 'not_in_contract' });
  });

  it('при нескольких ролях берётся самый широкий охват', () => {
    const grants = grantsForRoles(['worker', 'dispatcher']);
    expect(grants).toContainEqual({ permission: 'tasks.view', scope: 'org' });
  });

  it('справочник прав совпадает с договором', async () => {
    const res = await asUser(worker).inject('/rights/catalog');
    expect(res.json().roles.map((r: { code: string }) => r.code)).toContain('director');
  });
});
