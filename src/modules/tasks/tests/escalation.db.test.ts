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

describe.skipIf(!url)('подъём: порции и время новых людей', () => {
  const make = async () => (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Тест', address: { text: 'Выдуманная, 2' } })).body.id as string;
  const levelOf = async (id: string) => (await call('director', 'GET', `/tasks/${id}`)).body.escalationLevel;
  /** Задача заведена раньше, чем сейчас: передвигаем её время, журнал не трогаем. */
  const age = (id: string, minutes: number) =>
    t.admin.query(`update core.tasks set created_at = now() - make_interval(mins => $2), due_at = now() + interval '5 hours' where id = $1`, [id, minutes]);

  it('проверяются все открытые задачи, а не только первая порция', async () => {
    const list = [];
    for (let i = 0; i < 5; i++) list.push(await make());
    expect(await runEscalation(t.appPool, later(31), 2)).toBeGreaterThanOrEqual(5);
    expect(await Promise.all(list.map(levelOf))).toEqual([1, 1, 1, 1, 1]);
    expect(await runEscalation(t.appPool, later(31), 2)).toBe(0);
  });

  it('после передачи «не взяли вовремя» считается заново, а общий срок — нет', async () => {
    const other = (await call('admin', 'POST', '/services', {
      title: 'Вторая служба', deliveryMode: 'manual', escalation: { notTakenMinutes: 30, directorAfterMinutes: 60 },
    })).body.id;
    const id = await make();
    await age(id, 45);
    await runEscalation(t.appPool);
    expect(await levelOf(id)).toBe(1);
    expect((await call('dispatcher', 'POST', `/tasks/${id}/transfer`, { serviceId: other, reason: 'Тест' })).status).toBe(200);
    await runEscalation(t.appPool, later(10));
    expect(await levelOf(id)).toBe(0);
    await runEscalation(t.appPool, later(31));
    expect(await levelOf(id)).toBe(1);
    await runEscalation(t.appPool, later(301));
    expect(await levelOf(id)).toBe(2);
  });

  it('после возврата на доработку сразу не поднимается', async () => {
    const roles = ['worker', 'master'];
    const w = (await call('admin', 'POST', '/people', { name: 'Тест Работник', roles, memberships: [{ serviceId: ids.s, position: 'worker' }] })).body.id;
    await t.api.enroll('admin', w, 'worker');
    const c = (await call('admin', 'POST', '/people', { name: 'Тест Начальник', roles: ['chief'], memberships: [{ serviceId: ids.s, position: 'chief' }] })).body.id;
    await t.api.enroll('admin', c, 'chief');
    const id = await make();
    await call('dispatcher', 'POST', `/tasks/${id}/assign`, { assigneeId: w });
    await call('worker', 'POST', `/tasks/${id}/complete`, {});
    await age(id, 45);
    expect((await call('chief', 'POST', `/tasks/${id}/return`, { reason: 'Тест' })).status).toBe(200);
    await runEscalation(t.appPool, later(10));
    expect(await levelOf(id)).toBe(0);
    await runEscalation(t.appPool, later(31));
    expect(await levelOf(id)).toBe(1);
  });
});
