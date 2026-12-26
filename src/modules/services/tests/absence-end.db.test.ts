import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const H = 3600_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест продления');
  ids.a = (await call('admin', 'POST', '/services', { title: 'ЖЭУ А', deliveryMode: 'on_duty' })).body.id;
  ids.b = (await call('admin', 'POST', '/services', { title: 'ЖЭУ Б', deliveryMode: 'manual' })).body.id;
  ids.w = await person('aw', ['worker'], [{ serviceId: ids.a, position: 'worker' }]);
  ids.w2 = await person('aw2', ['worker'], [{ serviceId: ids.a, position: 'worker' }]);
  ids.bw = await person('bw', ['worker'], [{ serviceId: ids.b, position: 'worker' }]);
  await person('ac', ['chief'], [{ serviceId: ids.a, position: 'chief' }]);
  for (const p of [ids.w, ids.w2]) {
    await call('ac', 'POST', `/services/${ids.a}/duty`, { personId: p, startsAt: iso(-H), endsAt: iso(8 * H) });
  }
});
afterAll(async () => t?.close());

describe.skipIf(!url)('продление отсутствия', () => {
  it('продлить: та же запись, без дня на месте; повтор не портит; чужое изменение не затирается', async () => {
    const [start, end, longer] = [iso(-H), iso(24 * H), iso(72 * H)];
    const a = (await call('ac', 'POST', '/absences', { personId: ids.w, kind: 'sick', startsAt: start, endsAt: end })).body;
    const patch = (who: string, endsAt: string, expectedEndsAt: string) => call(who, 'PATCH', `/absences/${a.id}`, { endsAt, expectedEndsAt });
    expect((await patch('ac', longer, end)).body).toMatchObject({ id: a.id, startsAt: start, endsAt: longer });
    // Ответ не дошёл, запрос отправили снова.
    expect(await patch('ac', longer, end)).toMatchObject({ status: 200, body: { endsAt: longer } });
    // Другой начальник смотрел на прежний срок.
    expect(await patch('ac', iso(48 * H), end)).toMatchObject({ status: 409, body: { code: 'stale_version' } });
    expect((await patch('aw', iso(96 * H), longer)).status).toBe(403);
    expect((await patch('ac', iso(-2 * H), longer)).status).toBe(400);
    expect((await patch('ac', iso(400 * 24 * H), longer)).status).toBe(400);
    const list = (await call('ac', 'GET', `/absences?personId=${ids.w}`)).body.items;
    expect(list).toHaveLength(1);
    const log = (await call('ac', 'GET', '/journal?action=absences.updated')).body.items;
    expect(log).toHaveLength(1);
    // Вышел раньше — снова на смене.
    expect((await patch('ac', iso(-60_000), longer)).status).toBe(200);
    const now = (await call('ac', 'GET', `/services/${ids.a}/duty/now`)).body.items.map((s: { personId: string }) => s.personId);
    expect(now).toContain(ids.w);
    expect((await call('ac', 'DELETE', `/absences/${a.id}`)).status).toBe(204);
    expect((await patch('ac', longer, longer)).status).toBe(404);
  });

  it('чужой службе продлить нельзя', async () => {
    const a = (await call('admin', 'POST', '/absences', { personId: ids.bw, kind: 'sick', startsAt: iso(0), endsAt: iso(H) })).body;
    expect((await call('ac', 'PATCH', `/absences/${a.id}`, { endsAt: iso(2 * H), expectedEndsAt: a.endsAt })).status).toBe(403);
  });
});

describe.skipIf(!url)('повторы и одновременные правки графика', () => {
  it('одинаковые смены и отметки, даже отправленные разом, дают одну запись', async () => {
    const shift = { personId: ids.w, startsAt: iso(100 * H), endsAt: iso(112 * H) };
    const s = await Promise.all([1, 2, 3].map(() => call('ac', 'POST', `/services/${ids.a}/duty`, shift)));
    expect(s.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(s.map((r) => r.body.id)).size).toBe(1);
    const off = { personId: ids.w, kind: 'vacation', startsAt: iso(200 * H), endsAt: iso(224 * H) };
    const o = await Promise.all([1, 2, 3].map(() => call('ac', 'POST', '/absences', off)));
    expect(new Set(o.map((r) => r.body.id)).size).toBe(1);
    // Другая причина или срок — другая запись.
    expect((await call('ac', 'POST', '/absences', { ...off, kind: 'sick' })).body.id).not.toBe(o[0]!.body.id);
  });

  it('два начальника продлевают разом: проходит один, второй узнаёт об этом', async () => {
    const a = (await call('ac', 'POST', '/absences', { personId: ids.w2, kind: 'sick', startsAt: iso(300 * H), endsAt: iso(310 * H) })).body;
    const r = await Promise.all([320, 330].map((h) => call('ac', 'PATCH', `/absences/${a.id}`, { endsAt: iso(h * H), expectedEndsAt: a.endsAt })));
    expect(r.map((x) => x.status).sort()).toEqual([200, 409]);
  });
});
