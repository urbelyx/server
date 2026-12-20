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
  await seedOrg(t, 'Тест отсутствия');
  ids.a = (await call('admin', 'POST', '/services', { title: 'ЖЭУ А', deliveryMode: 'on_duty' })).body.id;
  ids.b = (await call('admin', 'POST', '/services', { title: 'ЖЭУ Б', deliveryMode: 'manual' })).body.id;
  ids.w = await person('aw', ['worker'], [{ serviceId: ids.a, position: 'worker' }]);
  ids.w2 = await person('aw2', ['worker'], [{ serviceId: ids.a, position: 'worker' }]);
  ids.bw = await person('bw', ['worker'], [{ serviceId: ids.b, position: 'worker' }]);
  await person('ac', ['chief'], [{ serviceId: ids.a, position: 'chief' }]);
  await person('ad', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'abs', title: 'Течь', dueMinutes: 120, serviceId: ids.a })).body.id;
  for (const p of [ids.w, ids.w2]) {
    await call('ac', 'POST', `/services/${ids.a}/duty`, { personId: p, startsAt: iso(-H), endsAt: iso(8 * H) });
  }
});
afterAll(async () => t?.close());

describe.skipIf(!url)('отсутствия сотрудников', () => {
  it('начальник отмечает своему; чужой службе — нельзя; неверный период — 400', async () => {
    const r = await call('ac', 'POST', '/absences', { personId: ids.w, kind: 'sick', startsAt: iso(-H), endsAt: iso(48 * H), note: 'до пятницы' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ personId: ids.w, personName: 'Тест aw', kind: 'sick', note: 'до пятницы' });
    ids.abs = r.body.id;
    expect((await call('ac', 'POST', '/absences', { personId: ids.bw, kind: 'vacation', startsAt: iso(0), endsAt: iso(H) })).status).toBe(403);
    expect((await call('ac', 'POST', '/absences', { personId: ids.w2, kind: 'vacation', startsAt: iso(H), endsAt: iso(0) })).status).toBe(400);
    expect((await call('aw', 'POST', '/absences', { personId: ids.w, kind: 'day_off', startsAt: iso(0), endsAt: iso(H) })).status).toBe(403);
  });

  it('отсутствующему задача сама не уходит; в нагрузке он помечен и в конце; в «кто на смене» его нет', async () => {
    const task = (await call('ad', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Отпускная, 1' } })).body;
    expect(task.assigneeId).toBe(ids.w2);
    const load = (await call('ac', 'GET', `/tasks/workload?serviceId=${ids.a}`)).body.items;
    expect(load.at(-1)).toMatchObject({ personId: ids.w, absent: true, absenceKind: 'sick', onDuty: false });
    const now = (await call('ac', 'GET', `/services/${ids.a}/duty/now`)).body.items.map((s: { personId: string }) => s.personId);
    expect(now).toEqual([ids.w2]);
  });

  it('список по службе и периоду; другой службы не видно; удалить — снова в работе', async () => {
    const list = (await call('ac', 'GET', `/absences?from=${encodeURIComponent(iso(-2 * H))}`)).body.items;
    expect(list.map((a: { id: string }) => a.id)).toEqual([ids.abs]);
    expect((await call('ac', 'GET', `/absences?serviceId=${ids.b}`)).status).toBe(403);
    expect((await call('ac', 'DELETE', `/absences/${ids.abs}`)).status).toBe(204);
    const load = (await call('ac', 'GET', `/tasks/workload?serviceId=${ids.a}`)).body.items;
    expect(load.find((x: { personId: string }) => x.personId === ids.w)).toMatchObject({ absent: false, onDuty: true });
  });

  it('журнал: начальник видит действия своей службы и задачи по номеру; работнику нельзя', async () => {
    const page = (await call('ac', 'GET', '/journal?action=absences&limit=1')).body;
    expect(page.items[0]).toMatchObject({ action: 'absences.deleted', actorName: 'Тест ac', objectType: 'absence' });
    const next = (await call('ac', 'GET', `/journal?action=absences&limit=1&cursor=${page.nextCursor}`)).body;
    expect(next.items[0].action).toBe('absences.created');
    const task = (await call('ad', 'GET', '/tasks?limit=1')).body.items[0];
    const byNumber = (await call('ac', 'GET', `/journal?taskNumber=${task.number}`)).body.items;
    expect(byNumber.map((i: { action: string }) => i.action)).toContain('tasks.created');
    expect(byNumber.every((i: { taskNumber: number }) => i.taskNumber === task.number)).toBe(true);
    expect((await call('aw', 'GET', '/journal')).status).toBe(403);
  });
});
