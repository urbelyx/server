import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const H = 3600_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
type Row = Record<string, unknown>;

async function person(name: string, roles: string[], memberships: object[]) {
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', ids[name]!, name);
}
const away = async (who: string, personId: string): Promise<Row> =>
  (await call(who, 'GET', `/absences?personId=${personId}`)).body.items[0];

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест причина отсутствия');
  ids.a = (await call('admin', 'POST', '/services', { title: 'ЖЭУ А', deliveryMode: 'manual' })).body.id;
  ids.b = (await call('admin', 'POST', '/services', { title: 'ЖЭУ Б', deliveryMode: 'manual' })).body.id;
  await person('rw', ['worker'], [{ serviceId: ids.a, position: 'worker' }]);
  await person('rw2', ['worker'], [{ serviceId: ids.a, position: 'worker' }]);
  await person('rm', ['master'], [{ serviceId: ids.a, position: 'master' }]);
  await person('rc', ['chief'], [{ serviceId: ids.a, position: 'chief' }]);
  await person('rcb', ['chief'], [{ serviceId: ids.b, position: 'chief' }]);
  await person('rd', ['dispatcher'], []);
  await person('rdir', ['director'], []);
  await person('rk', ['personnel'], []);
  for (const p of [ids.rw, ids.rc]) {
    const r = await call('admin', 'POST', '/absences', { personId: p, kind: 'sick', startsAt: iso(-H), endsAt: iso(48 * H), note: 'справка будет' });
    expect(r.status).toBe(201);
  }
});
afterAll(async () => t?.close());

describe.skipIf(!url)('причина отсутствия', () => {
  it('в календаре: кто ведёт график и сам сотрудник видят, остальные — только срок', async () => {
    for (const who of ['admin', 'rk', 'rc', 'rm', 'rw']) {
      expect(await away(who, ids.rw!), who).toMatchObject({ kind: 'sick', note: 'справка будет' });
    }
    for (const who of ['rw2', 'rd', 'rdir']) {
      const a = await away(who, ids.rw!);
      expect(a, who).toMatchObject({ personId: ids.rw, personName: 'Тест rw' });
      expect(a.endsAt, who).toBeTruthy();
      expect(Object.keys(a), who).not.toEqual(expect.arrayContaining(['kind']));
      expect(JSON.stringify(a), who).not.toMatch(/sick|справка/);
    }
  });

  it('в нагрузке: диспетчер видит «отсутствует», начальник — причину', async () => {
    const find = async (who: string): Promise<Row> =>
      (await call(who, 'GET', `/tasks/workload?serviceId=${ids.a}`)).body.items.find((x: Row) => x.personId === ids.rw);
    expect(await find('rc')).toMatchObject({ absent: true, absenceKind: 'sick' });
    const seen = await find('rd');
    expect(seen).toMatchObject({ absent: true });
    expect(seen.absentUntil).toBeTruthy();
    expect(seen).not.toHaveProperty('absenceKind');
  });

  it('кто отвечает за службу: без причины — absent, доступность та же', async () => {
    const chief = async (who: string): Promise<Row> => (await call(who, 'GET', `/services/${ids.a}/responsible`)).body.chiefs[0];
    expect(await chief('rm')).toMatchObject({ available: false, reason: 'sick' });
    expect(await chief('rd')).toMatchObject({ available: false, reason: 'absent' });
    expect(await chief('rw2')).toMatchObject({ available: false, reason: 'absent' });
  });

  it('в журнале: директор читает запись без причины, кадры — с ней', async () => {
    const entry = async (who: string): Promise<Row> =>
      (await call(who, 'GET', '/journal?action=absences.created')).body.items.find((i: { details: Row }) => i.details.personId === ids.rw);
    expect((await entry('rk')).details).toMatchObject({ kind: 'sick' });
    expect((await entry('rdir')).details).toEqual({ personId: ids.rw });
  });

  it('перевели в другую службу: причину видит новый начальник, прежний — уже нет', async () => {
    await call('admin', 'POST', '/absences', { personId: ids.rw2, kind: 'vacation', startsAt: iso(-H), endsAt: iso(H) });
    expect(await away('rc', ids.rw2!)).toMatchObject({ kind: 'vacation' });
    expect((await call('admin', 'PATCH', `/people/${ids.rw2}`, { memberships: [{ serviceId: ids.b, position: 'worker' }], reason: 'Приказ' })).status).toBe(200);
    expect(await away('rcb', ids.rw2!)).toMatchObject({ kind: 'vacation' });
    expect(await away('rc', ids.rw2!)).toBeUndefined();
  });
});
