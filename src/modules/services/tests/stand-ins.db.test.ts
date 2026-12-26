// Замещение начальника и поручение приёмки: кто назначает, что получает, когда снимается. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const DAY = 24 * 3600_000;
const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const reason = 'Приказ (проверка)';

async function person(name: string, roles: string[], memberships: object[]) {
  const res = await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships });
  expect(res.status).toBe(201);
  ids[name] = res.body.id;
  await t.api.enroll('admin', ids[name], name);
}

/** Задача службы, выполненная работником: ждёт приёмки. */
async function done(service = ids.svc!, worker = 'worker'): Promise<string> {
  const task = (await call('dispatcher', 'POST', '/tasks', { workTypeId: service === ids.svc ? ids.wt : ids.wt2, title: 'Проверка', address: { text: 'ул. Выдуманная, 1' } })).body;
  await call('dispatcher', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids[worker] });
  expect((await call(worker, 'POST', `/tasks/${task.id}/complete`, { note: 'Готово' })).status).toBe(200);
  return task.id;
}
const confirm = async (who: string, id: string) => (await call(who, 'POST', `/tasks/${id}/confirm`)).status;
const standIn = (who: string, body: object, svc = ids.svc) => call(who, 'POST', `/services/${svc}/stand-ins`, { reason, ...body });
const stop = (who: string, id: string) => call(who, 'POST', `/services/${ids.svc}/stand-ins/${id}/end`, { reason });
const setOrder = (names: string[]) => call('hr', 'PUT', `/services/${ids.svc}/deputy-order`, { personIds: names.map((n) => ids[n]), reason });
const offline = (name: string, availability: string) => call('admin', 'PUT', `/people/${ids[name]}/availability`, { availability });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест замещение');
  const svc = async (title: string, isDefault = false) => (await call('admin', 'POST', '/services', { title, deliveryMode: 'manual', isDefault })).body.id;
  ids.svc = await svc('Участок А', true);
  ids.svc2 = await svc('Участок Б');
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'a', title: 'А', dueMinutes: 60, serviceId: ids.svc })).body.id;
  ids.wt2 = (await call('admin', 'POST', '/work-types', { code: 'b', title: 'Б', dueMinutes: 60, serviceId: ids.svc2 })).body.id;
  const at = (position: string, serviceId = ids.svc) => ({ serviceId, position });
  await person('hr', ['personnel'], []);
  await person('dispatcher', ['dispatcher'], []);
  await person('chief', ['chief'], [at('chief'), at('worker', ids.svc2)]);
  await person('master', ['master'], [at('master')]);
  await person('worker', ['worker'], [at('worker'), at('worker', ids.svc2)]);
  await person('senior', ['worker'], [at('worker'), at('worker', ids.svc2)]);
  await person('alien', ['worker'], [at('worker', ids.svc2)]);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('кто принимает работу', () => {
  it('мастер принимает только по поручению, прекращение снимает право сразу', async () => {
    const id = await done();
    expect(await confirm('master', id)).toBe(403);
    expect((await standIn('hr', { personId: ids.senior, kind: 'acceptance' })).body.code).toBe('not_master');
    const given = await standIn('hr', { personId: ids.master, kind: 'acceptance' });
    expect(given).toMatchObject({ status: 201, body: { state: 'active', endsAt: null, reason } });
    expect((await call('master', 'GET', '/me')).body.grants).toContainEqual({ permission: 'tasks.confirm', scope: 'service', serviceIds: [ids.svc] });
    expect(await confirm('master', id)).toBe(200);
    expect((await stop('hr', given.body.id)).body).toMatchObject({ state: 'ended', endReason: reason });
    expect(await confirm('master', await done())).toBe(403);
    expect((await stop('hr', given.body.id)).body.code).toBe('already_ended');
  });

  it('начальник принимает только там, где он начальник', async () => {
    // В другой службе он работник: чужой заявки там и не видит.
    expect(await confirm('chief', await done(ids.svc2))).toBe(404);
    expect(await confirm('chief', await done())).toBe(200);
  });
});

describe.skipIf(!url)('заместитель', () => {
  it('видит и ведёт задачи только этой службы, свои в другой видит как раньше, чужие там — нет', async () => {
    const here = await done();
    const there = await done(ids.svc2);
    expect((await call('senior', 'GET', `/tasks/${here}`)).status).toBe(404);
    const s = await standIn('hr', { personId: ids.senior, kind: 'deputy', endsAt: later(DAY) });
    expect(s.status).toBe(201);
    expect((await call('senior', 'GET', `/tasks/${here}`)).status).toBe(200);
    expect((await call('senior', 'GET', `/tasks/${there}`)).status).toBe(404);
    const list = (await call('senior', 'GET', '/tasks?limit=200')).body.items;
    expect(list.every((x: { serviceId: string; assigneeId: string }) => x.serviceId === ids.svc || x.assigneeId === ids.senior)).toBe(true);
    expect(list.some((x: { id: string }) => x.id === here)).toBe(true);
    expect((await call('senior', 'GET', '/people')).body.items.some((p: { id: string }) => p.id === ids.alien)).toBe(false);
    expect(await confirm('senior', here)).toBe(200);
    expect((await standIn('senior', { personId: ids.worker, kind: 'deputy', endsAt: later(DAY) })).status).toBe(403);
    expect((await call('senior', 'PATCH', `/people/${ids.worker}`, { name: 'Другой' })).status).toBe(403);
    await stop('hr', s.body.id);
    expect((await call('senior', 'GET', `/tasks/${here}`)).status).toBe(404);
  });

  it('свою работу не принимает и как заместитель', async () => {
    const s = await standIn('hr', { personId: ids.senior, kind: 'deputy', endsAt: later(DAY) });
    const res = await call('senior', 'POST', `/tasks/${await done(ids.svc, 'senior')}/confirm`);
    expect(res).toMatchObject({ status: 403, body: { code: 'own_work' } });
    await stop('hr', s.body.id);
  });

  it('срок закончился или ещё не начался — прав нет', async () => {
    const id = await done();
    const s = await standIn('hr', { personId: ids.senior, kind: 'deputy', startsAt: later(DAY), endsAt: later(2 * DAY) });
    expect(s.body.state).toBe('planned');
    expect(await confirm('senior', id)).toBe(403);
    await t.admin.query(`update core.delegations set starts_at = now() - interval '2 days', ends_at = now() - interval '1 minute' where id = $1`, [s.body.id]);
    expect(await confirm('senior', id)).toBe(403);
    const history = (await call('hr', 'GET', `/services/${ids.svc}/stand-ins`)).body.items;
    expect(history.find((x: { id: string }) => x.id === s.body.id).state).toBe('ended');
  });
});

describe.skipIf(!url)('журнал заместителя', () => {
  const last = async (action: string, objectId: string) => (await call('admin', 'GET', `/journal?action=${action}&objectId=${objectId}`)).body.items[0];

  it('действие под своей учётной записью с отметкой о замещении; своя обычная работа — без отметки', async () => {
    const s = await standIn('hr', { personId: ids.senior, kind: 'deputy', endsAt: later(DAY) });
    const make = async (workTypeId = ids.wt) =>
      (await call('dispatcher', 'POST', '/tasks', { workTypeId, title: 'Проверка', address: { text: 'ул. Выдуманная, 1' } })).body.id;
    const id = await make();
    expect((await call('senior', 'POST', `/tasks/${id}/assign`, { assigneeId: ids.worker })).status).toBe(200);
    expect(await last('tasks.assign', id)).toMatchObject({ actorId: ids.senior, details: { deputyIn: [ids.svc] } });
    await call('worker', 'POST', `/tasks/${id}/complete`, { note: 'Готово' });
    expect(await confirm('senior', id)).toBe(200);
    expect((await last('tasks.confirm', id)).details).toMatchObject({ as: 'deputy', deputyIn: [ids.svc] });
    const shift = await call('senior', 'POST', `/services/${ids.svc}/duty`, { personId: ids.worker, startsAt: later(3600_000), endsAt: later(7200_000) });
    expect((await last('duty.created', shift.body.id)).details.deputyIn).toEqual([ids.svc]);
    for (const own of [await done(ids.svc, 'senior'), await done(ids.svc2, 'senior')]) {
      expect((await last('tasks.complete', own)).details.deputyIn).toBeUndefined();
    }
    expect((await last('tasks.assign', await done())).details.deputyIn).toBeUndefined();
    await stop('hr', s.body.id);
  });
});

describe.skipIf(!url)('кто назначает', () => {
  it('начальник — только на срок и только из утверждённого списка; себя — никто', async () => {
    expect((await standIn('chief', { personId: ids.senior, kind: 'deputy', endsAt: later(DAY) })).body.code).toBe('not_in_order');
    expect((await setOrder(['senior'])).status).toBe(200);
    expect((await standIn('chief', { personId: ids.senior, kind: 'deputy' })).body.code).toBe('end_required');
    expect((await standIn('chief', { personId: ids.master, kind: 'acceptance' })).status).toBe(403);
    expect((await standIn('chief', { personId: ids.chief, kind: 'deputy', endsAt: later(DAY) })).body.code).toBe('own_rights');
    expect((await standIn('chief', { personId: ids.alien, kind: 'deputy', endsAt: later(DAY) }, ids.svc2)).status).toBe(403);
    expect((await call('chief', 'PUT', `/services/${ids.svc}/deputy-order`, { personIds: [ids.worker], reason })).status).toBe(403);
    const ok = await standIn('chief', { personId: ids.senior, kind: 'deputy', endsAt: later(DAY) });
    expect(ok.status).toBe(201);
    expect((await standIn('hr', { personId: ids.senior, kind: 'deputy' })).body.code).toBe('already_assigned');
    expect((await stop('chief', ok.body.id)).status).toBe(200);
    expect((await standIn('hr', { personId: ids.alien, kind: 'deputy' })).body.code).toBe('not_in_service');
    expect((await standIn('hr', { personId: ids.senior, kind: 'deputy', startsAt: later(-DAY) })).status).toBe(400);
    expect((await standIn('master', { personId: ids.worker, kind: 'deputy' })).status).toBe(403);
  });

  it('в журнале — автор, основание, срок и прежние полномочия', async () => {
    const items = (await call('admin', 'GET', '/journal?action=standins.created')).body.items;
    expect(items[0]).toMatchObject({ actorId: expect.any(String), details: { reason, before: { roles: ['worker'], position: 'worker', delegations: [] } } });
    expect(items[0].details.endsAt).toBeTruthy();
  });
});

describe.skipIf(!url)('начальник внезапно отсутствует', () => {
  const chain = async () => (await call('dispatcher', 'GET', `/services/${ids.svc}/responsible`)).body;

  it('замещает первый доступный из списка, пока начальник не вернулся', async () => {
    await setOrder(['senior', 'worker']);
    const id = await done(ids.svc, 'worker');
    expect((await chain()).deputies).toEqual([]);
    expect(await confirm('senior', id)).toBe(403);
    await offline('chief', 'offline');
    expect((await chain()).chiefs[0]).toMatchObject({ available: false, reason: 'offline' });
    expect((await chain()).deputies).toMatchObject([{ personId: ids.senior, automatic: true }]);
    await offline('senior', 'offline');
    expect((await chain()).deputies).toMatchObject([{ personId: ids.worker, automatic: true }]);
    await offline('senior', 'available');
    expect(await confirm('senior', id)).toBe(200);
    const log = (await call('admin', 'GET', `/journal?action=tasks.confirm&objectId=${id}`)).body.items;
    expect(log[0].details.as).toBe('deputy_by_order');
    await offline('chief', 'available');
    expect(await confirm('senior', await done(ids.svc, 'worker'))).toBe(403);
  });

  it('никого нет — заявка ждёт приёмки, список принимающих без доступных', async () => {
    await setOrder([]);
    await offline('chief', 'offline');
    expect((await chain()).acceptors.some((p: { available: boolean }) => p.available)).toBe(false);
    const id = await done();
    expect((await call('dispatcher', 'GET', `/tasks/${id}`)).body.status).toBe('done');
    await offline('chief', 'available');
  });

  it('другая организация назначений не видит', async () => {
    await seedOrg(t, 'Тест замещение, чужая', 'admin2');
    expect((await call('admin2', 'GET', `/services/${ids.svc}/stand-ins`)).status).toBe(404);
    expect((await standIn('admin2', { personId: ids.senior, kind: 'deputy' })).status).toBe(404);
  });
});
