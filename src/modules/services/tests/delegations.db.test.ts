// Именные полномочия для любых модулей. Вид test_signal заведён только здесь, данные выдуманные.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadContract } from '../../../contract/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { holdersOf } from '../index.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const reason = 'Распоряжение (проверка)';
const later = (ms: number) => new Date(Date.now() + ms).toISOString();
const HOUR = 3600_000;
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const give = (who: string, body: object) => call(who, 'POST', '/delegations', { kind: 'test_signal', serviceId: ids.svc, reason, ...body });
const stop = (id: string) => call('hr', 'POST', `/delegations/${id}/end`, { reason });
const scope = async (who: string) =>
  (await call(who, 'GET', '/me')).body.grants.find((g: { permission: string }) => g.permission === 'duty.manage')?.scope ?? null;
const holders = (serviceId = ids.svc!) => withOrg(t.appPool, orgId, (db) => holdersOf(db, 'duty.manage', serviceId));

async function person(name: string, roles: string[], memberships: object[] = []) {
  const res = await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships });
  expect(res.status).toBe(201);
  ids[name] = res.body.id;
  await t.api.enroll('admin', ids[name], name);
}

beforeAll(async () => {
  if (!url) return;
  loadContract().standIns.push({ code: 'test_signal', title: 'Проверка', scopes: ['service', 'org'], grants: ['duty.manage'] });
  t = await setupDb();
  await seedOrg(t, 'Тест полномочия');
  const svc = async (title: string) => (await call('admin', 'POST', '/services', { title, deliveryMode: 'manual' })).body.id;
  ids.svc = await svc('Участок А');
  ids.svc2 = await svc('Участок Б');
  await person('hr', ['personnel']);
  await person('outsider', ['worker']);
  await person('chief', ['chief'], [{ serviceId: ids.svc, position: 'chief' }]);
  await person('senior', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  orgId = (await t.admin.query(`select org_id from core.people where id = $1`, [ids.hr])).rows[0].org_id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('кому и где', () => {
  it('в одной службе человеку не из неё, досрочное прекращение снимает сразу, история остаётся', async () => {
    expect(await scope('outsider')).toBeNull();
    const d = await give('hr', { personId: ids.outsider });
    expect(d).toMatchObject({ status: 201, body: { state: 'active', serviceId: ids.svc, endsAt: null } });
    expect(await scope('outsider')).toBe('service');
    const shift = { personId: ids.senior, startsAt: later(HOUR), endsAt: later(2 * HOUR) };
    expect((await call('outsider', 'POST', `/services/${ids.svc}/duty`, shift)).status).not.toBe(403);
    expect((await call('outsider', 'POST', `/services/${ids.svc2}/duty`, shift)).status).toBeGreaterThanOrEqual(403);
    expect((await give('hr', { personId: ids.outsider })).body.code).toBe('already_assigned');
    expect((await stop(d.body.id)).body).toMatchObject({ state: 'ended', endReason: reason });
    expect((await stop(d.body.id)).body.code).toBe('already_ended');
    expect(await scope('outsider')).toBeNull();
    expect((await call('hr', 'GET', `/delegations?personId=${ids.outsider}`)).body.items).toHaveLength(1);
  });

  it('на всю организацию и только на срок', async () => {
    const d = await give('hr', { personId: ids.outsider, serviceId: null, endsAt: later(HOUR) });
    expect(await scope('outsider')).toBe('org');
    expect((await holders(ids.svc2)).some((h) => h.personId === ids.outsider && h.via === 'delegation')).toBe(true);
    await t.admin.query(`update core.delegations set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' where id = $1`, [d.body.id]);
    expect(await scope('outsider')).toBeNull();
    expect((await holders(ids.svc2)).some((h) => h.personId === ids.outsider)).toBe(false);
  });
});

describe.skipIf(!url)('часы ядра и базы расходятся', () => {
  // Меняется только Date у ядра: таймеры и соединение с базой настоящие.
  it.each([['спешат', 60_000], ['отстают', -60_000]])('часы ядра %s: полномочие и замещение действуют сразу и снимаются сразу', async (_name, shift) => {
    await call('hr', 'GET', '/me');
    await call('outsider', 'GET', '/me');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + shift });
    try {
      const d = await give('hr', { personId: ids.outsider });
      expect(d.body.state).toBe('active');
      expect(await scope('outsider')).toBe('service');
      expect((await holders()).some((h) => h.personId === ids.outsider)).toBe(true);
      expect((await give('hr', { personId: ids.outsider })).body.code).toBe('already_assigned');
      expect((await stop(d.body.id)).body.state).toBe('ended');
      expect(await scope('outsider')).toBeNull();
      const s = await call('hr', 'POST', `/services/${ids.svc}/stand-ins`, { personId: ids.senior, kind: 'deputy', reason });
      expect(s.body.state).toBe('active');
      expect((await call('hr', 'GET', `/services/${ids.svc}/responsible`)).body.deputies).toMatchObject([{ personId: ids.senior }]);
      await call('hr', 'POST', `/services/${ids.svc}/stand-ins/${s.body.id}/end`, { reason });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe.skipIf(!url)('кто даёт', () => {
  it('только ответственный, не себе, известный вид, заместитель — своим путём', async () => {
    expect((await give('chief', { personId: ids.senior })).status).toBe(403);
    expect((await call('chief', 'GET', '/delegations')).status).toBe(403);
    expect((await give('hr', { personId: ids.hr })).body.code).toBe('own_rights');
    expect((await give('hr', { personId: ids.senior, kind: 'no_such' })).body.code).toBe('unknown_kind');
    expect((await give('hr', { personId: ids.senior, kind: 'deputy' })).body.code).toBe('use_stand_ins');
    expect((await give('hr', { personId: ids.senior, reason: '  ' })).status).toBe(400);
  });

  it('вид только для службы на всю организацию не выдаётся', async () => {
    const spec = loadContract().standIns.find((s) => s.code === 'test_signal')!;
    spec.scopes = ['service'];
    expect((await give('hr', { personId: ids.senior, serviceId: null })).body.code).toBe('bad_scope');
    spec.scopes = ['service', 'org'];
  });

  it('другая организация не видит и не прекращает', async () => {
    const d = await give('hr', { personId: ids.outsider });
    await seedOrg(t, 'Тест полномочия, чужая', 'admin2');
    expect((await call('admin2', 'GET', '/delegations')).body.items).toEqual([]);
    expect((await call('admin2', 'POST', `/delegations/${d.body.id}/end`, { reason })).status).toBe(404);
    expect((await give('admin2', { personId: ids.outsider })).status).toBe(404);
    await stop(d.body.id);
  });
});

describe.skipIf(!url)('заместитель начальника', () => {
  const rights = async () => (await call('senior', 'GET', '/me')).body.grants as { permission: string; scope: string }[];
  const has = async () => (await rights()).find((g) => g.permission === 'settings.manage')?.scope ?? null;
  const appoint = () => call('hr', 'POST', `/services/${ids.svc}/stand-ins`, { personId: ids.senior, kind: 'deputy', endsAt: later(HOUR), reason });
  const spec = () => loadContract().standIns.find((s) => s.code === 'test_signal')!;

  it('получает личное полномочие начальника только с разрешением на передачу, на всю организацию — никогда', async () => {
    spec().grants = ['settings.manage'];
    const stand = await appoint();
    const kept = await give('hr', { personId: ids.chief });
    expect(kept.body.toDeputy).toBe(false);
    expect(await has()).toBeNull();
    await stop(kept.body.id);
    const passed = await give('hr', { personId: ids.chief, toDeputy: true });
    expect(await has()).toBe('service');
    await stop(passed.body.id);
    expect(await has()).toBeNull();
    expect((await give('hr', { personId: ids.chief, serviceId: null, toDeputy: true })).body.code).toBe('org_not_transferable');
    const org = await give('hr', { personId: ids.chief, serviceId: null });
    expect(await has()).toBeNull();
    await stop(org.body.id);
    await call('hr', 'POST', `/services/${ids.svc}/stand-ins/${stand.body.id}/end`, { reason });
  });

  it('после замещения снимается только переданное, своё такое же полномочие остаётся', async () => {
    const passed = await give('hr', { personId: ids.chief, toDeputy: true });
    const own = await give('hr', { personId: ids.senior });
    const stand = await appoint();
    expect(await has()).toBe('service');
    await t.admin.query(`update core.delegations set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 minute' where id = $1`, [stand.body.id]);
    expect((await rights()).some((g) => g.permission === 'tasks.assign')).toBe(false);
    expect(await has()).toBe('service');
    await stop(own.body.id);
    expect(await has()).toBeNull();
    await stop(passed.body.id);
    spec().grants = ['duty.manage'];
  });

  it('управлять ролями и назначать заместителей не может', async () => {
    await appoint();
    const codes = (await rights()).map((g) => g.permission);
    for (const code of ['people.manage', 'people.appoint', 'people.privileged', 'standins.manage', 'settings.manage']) expect(codes).not.toContain(code);
  });

  it('в списке имеющих право видно, почему человек недоступен', async () => {
    await call('admin', 'PUT', `/people/${ids.senior}/availability`, { availability: 'offline' });
    expect((await holders()).find((h) => h.personId === ids.senior)).toMatchObject({ via: 'deputy', available: false, reason: 'offline' });
    expect((await holders()).find((h) => h.personId === ids.chief)?.available).toBe(true);
  });
});
