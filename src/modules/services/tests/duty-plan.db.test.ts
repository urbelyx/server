import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const H = 3600_000;
const D = 24 * H;
// Полночь впереди: все времена теста считаются от неё.
const zero = Math.ceil(Date.now() / D) * D + D;
const at = (day: number, hour = 0) => new Date(zero + day * D + hour * H).toISOString();
const shifts = (days: number[], from = 8, long = 24) => days.map((d) => ({ startsAt: at(d, from), endsAt: at(d, from + long) }));
const plan = (who: string, personId: string, list: object[], service = ids.a) => call(who, 'POST', `/services/${service}/duty/plan`, { personId, shifts: list });
const stand = async (personId: string, service = ids.a) => (await call('admin', 'GET', `/services/${service}/duty?from=${at(-9)}&to=${at(200)}`)).body.items
  .filter((s: { personId: string }) => s.personId === personId) as { id: string; startsAt: string }[];

async function person(name: string, roles: string[], services: string[], position = 'worker') {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships: services.map((serviceId) => ({ serviceId, position })) })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест графика вперёд');
  for (const [k, title] of [['a', 'ЖЭУ А'], ['b', 'ЖЭУ Б']]) ids[k!] = (await call('admin', 'POST', '/services', { title, deliveryMode: 'manual' })).body.id;
  for (const k of ['p1', 'p2', 'p3', 'p4']) ids[k] = await person(k, ['worker'], [ids.a!, ids.b!]);
  ids.other = await person('other', ['worker'], [ids.b!]);
  await person('pc', ['chief'], [ids.a!], 'chief');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('смены вперёд', () => {
  it('сутки через трое: повтор и одновременные запросы не удваивают, в журнале одна запись', async () => {
    const list = shifts([0, 4, 8, 12]);
    const r = await Promise.all([1, 2, 3].map(() => plan('pc', ids.p1!, list)));
    expect(r.map((x) => x.status)).toEqual([200, 200, 200]);
    expect(r.map((x) => x.body.created).sort()).toEqual([0, 0, 4]);
    expect(r.map((x) => x.body.same).sort()).toEqual([0, 4, 4]);
    expect(await stand(ids.p1!)).toHaveLength(4);
    const log = (await call('admin', 'GET', '/journal?action=duty.planned')).body.items;
    expect(log).toHaveLength(1);
    expect(log[0].details).toMatchObject({ serviceId: ids.a, count: 4, from: at(0, 8), to: at(12, 8) });
  });

  it('больничный и чужая смена пропускаются, стык суток — не пересечение', async () => {
    await call('admin', 'POST', '/absences', { personId: ids.p2, kind: 'sick', startsAt: at(2), endsAt: at(4) });
    await call('admin', 'POST', `/services/${ids.b}/duty`, { personId: ids.p2, startsAt: at(6, 20), endsAt: at(7, 6) });
    expect((await plan('pc', ids.p2!, shifts([0, 1, 2, 3, 4, 5, 6, 7], 8, 12))).body).toEqual({ created: 6, same: 0, busy: 0, away: 2 });
    expect((await plan('pc', ids.p2!, shifts([1, 6, 9, 10], 20, 12))).body).toEqual({ created: 2, same: 0, busy: 1, away: 1 });
    expect(await stand(ids.p2!)).toHaveLength(8);
  });

  it('всё или ничего: одна плохая смена не даёт поставить остальные', async () => {
    const bad: [string, object[]][] = [
      ['пересекаются', [...shifts([0, 1]), ...shifts([1], 20)]], ['прошедшее', [...shifts([-9]), ...shifts([1])]],
      ['дольше трёх месяцев', shifts([0, 94])], ['дольше недели', shifts([0], 0, 169)], ['пусто', []],
    ];
    for (const [why, list] of bad) expect((await plan('pc', ids.p3!, list)).status, why).toBe(400);
    expect((await plan('pc', ids.p3!, shifts([0, 93]))).body.created).toBe(2);
    expect(await stand(ids.p3!)).toHaveLength(2);
  });

  it('права прежние: работнику и чужой службе нельзя, человека не из службы не поставить', async () => {
    expect((await plan('p4', ids.p4!, shifts([0]))).status).toBe(403);
    expect([403, 404]).toContain((await plan('pc', ids.p4!, shifts([0]), ids.b)).status);
    expect((await plan('pc', ids.other!, shifts([0]))).status).toBe(409);
    expect((await call('p4', 'POST', `/services/${ids.a}/duty/plan/remove`, { personId: ids.p4, shiftIds: [ids.p4] })).status).toBe(403);
  });
});

describe.skipIf(!url)('убрать будущие смены', () => {
  it('начавшаяся остаётся, чужие смены не задеты, повтор безопасен', async () => {
    const now = (await call('admin', 'POST', `/services/${ids.a}/duty`, { personId: ids.p4, startsAt: new Date(Date.now() - H).toISOString(), endsAt: new Date(Date.now() + H).toISOString() })).body;
    await plan('pc', ids.p4!, shifts([0, 4, 8]));
    const mine = await stand(ids.p4!);
    const later = (await call('admin', 'POST', `/services/${ids.a}/duty`, { personId: ids.p4, startsAt: at(20), endsAt: at(20, 8) })).body;
    const alien = (await stand(ids.p1!))[0]!.id;
    const drop = () => call('pc', 'POST', `/services/${ids.a}/duty/plan/remove`, { personId: ids.p4, shiftIds: [...mine.map((s) => s.id), alien] });
    expect(await drop()).toMatchObject({ status: 200, body: { removed: 3, started: 1 } });
    expect((await drop()).body).toEqual({ removed: 0, started: 1 });
    expect((await stand(ids.p4!)).map((s) => s.id)).toEqual([now.id, later.id]);
    expect((await stand(ids.p1!))).toHaveLength(4);
    const log = (await call('admin', 'GET', '/journal?action=duty.unplanned')).body.items;
    expect(log).toHaveLength(1);
    expect(log[0].details).toMatchObject({ count: 3 });
  });

  it('журнал помнит, чью смену и на какое время поставили и убрали: в базе её уже нет', async () => {
    const shift = { personId: ids.p4, startsAt: at(30), endsAt: at(30, 8) };
    const { id } = (await call('pc', 'POST', `/services/${ids.a}/duty`, shift)).body;
    expect((await call('pc', 'DELETE', `/services/${ids.a}/duty/${id}`)).status).toBe(204);
    const said = { serviceId: ids.a, personId: ids.p4, startsAt: new Date(shift.startsAt).toISOString(), endsAt: new Date(shift.endsAt).toISOString() };
    for (const action of ['duty.created', 'duty.deleted']) {
      expect((await call('admin', 'GET', `/journal?action=${action}&objectId=${id}`)).body.items[0].details, action).toEqual(said);
    }
  });
});
