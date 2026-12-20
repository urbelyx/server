import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runEscalation } from '../index.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест подъём');
  ids.s = (await call('admin', 'POST', '/services', {
    title: 'Служба', deliveryMode: 'manual', isDefault: true, escalation: { notTakenMinutes: 30, directorAfterMinutes: 60 },
  })).body.id;
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'fix', title: 'Ремонт', dueMinutes: 120 })).body.id;
  const director = (await call('admin', 'POST', '/people', { name: 'Тест Директор', roles: ['director'] })).body.id;
  await t.api.enroll('admin', director, 'director');
  const dispatcher = (await call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', dispatcher, 'dispatcher');
  ids.task = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Тест', address: { text: 'Выдуманная, 1' } })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('подъём задачи на настоящей базе', () => {
  const level = async () => (await call('director', 'GET', `/tasks/${ids.task}`)).body.escalationLevel;

  it('настройки подъёма сохраняются в службе', async () => {
    const s = (await call('admin', 'GET', `/services/${ids.s}`)).body;
    expect(s.escalation).toEqual({ notTakenMinutes: 30, directorAfterMinutes: 60 });
  });

  it('уровень растёт по шагам и попадает в журнал', async () => {
    await runEscalation(t.appPool, later(10));
    expect(await level()).toBe(0);
    expect(await runEscalation(t.appPool, later(31))).toBeGreaterThanOrEqual(1);
    expect(await level()).toBe(1);
    await runEscalation(t.appPool, later(121));
    expect(await level()).toBe(2);
    await runEscalation(t.appPool, later(185));
    expect(await level()).toBe(3);
    const { rows } = await t.admin.query(`select details from audit.journal where object_id = $1 and action = 'tasks.escalated' order by created_at`, [ids.task]);
    expect(rows.map((r) => r.details.to)).toEqual([1, 2, 3]);
  });

  it('фильтр «поднятые» показывает задачу, после отмены — нет', async () => {
    const before = (await call('director', 'GET', '/tasks?escalated=true')).body.items.map((x: { id: string }) => x.id);
    expect(before).toContain(ids.task);
    expect((await call('dispatcher', 'POST', `/tasks/${ids.task}/cancel`, { reason: 'Тест' })).status).toBe(200);
    const after = (await call('director', 'GET', '/tasks?escalated=true')).body.items;
    expect(after).toEqual([]);
  });
});
