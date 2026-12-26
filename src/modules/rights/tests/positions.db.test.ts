// Один человек с разными должностями в двух службах: права роли действуют только там, где должность ей подходит (Б6). Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { positionMismatches } from '../../orgs/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const PHONE = '+70000000001';
const HOUR = 3600_000;
const reason = 'Приказ (проверка)';
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const status = async (who: string, method: string, path: string, body?: unknown) => (await call(who, method, path, body)).status;

async function ok(who: string, method: string, path: string, body?: unknown) {
  const res = await call(who, method, path, body);
  expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
}

async function person(name: string, roles: string[], a: string | null, b: string | null) {
  const memberships = [...(a ? [{ serviceId: ids.a, position: a }] : []), ...(b ? [{ serviceId: ids.b, position: b }] : [])];
  ids[name] = (await ok('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).id;
  await t.api.enroll('admin', ids[name], name);
}

/** Заявка службы; assignee — сразу назначить. */
async function task(service: 'a' | 'b', assignee?: string): Promise<string> {
  const { id } = await ok('dispatcher', 'POST', '/tasks', {
    workTypeId: ids[`wt_${service}`], title: 'Проверка', address: { text: 'ул. Выдуманная, 1', premise: 'кв. 7' }, applicantPhone: PHONE,
  });
  if (assignee) await ok('dispatcher', 'POST', `/tasks/${id}/assign`, { assigneeId: ids[assignee] });
  return id;
}
const listed = async (who: string): Promise<string[]> => (await ok(who, 'GET', '/tasks?limit=100')).items.map((x: { id: string }) => x.id);
const grant = async (who: string, permission: string) =>
  (await ok(who, 'GET', '/me')).grants.find((g: { permission: string }) => g.permission === permission);
const shift = (name: string) => ({ personId: ids[name], startsAt: at(HOUR), endsAt: at(9 * HOUR) });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест должности');
  for (const [k, title] of [['a', 'Участок А'], ['b', 'Участок Б']] as const) {
    ids[k] = (await ok('admin', 'POST', '/services', { title, deliveryMode: 'manual', isDefault: k === 'a' })).id;
    ids[`wt_${k}`] = (await ok('admin', 'POST', '/work-types', { code: k, title: `Работа ${k}`, dueMinutes: 60, serviceId: ids[k] })).id;
  }
  await person('dispatcher', ['dispatcher'], null, null);
  await person('hr', ['personnel'], null, null);
  await person('master', ['master'], 'master', 'worker');
  await person('chief', ['chief'], 'chief', 'worker');
  await person('both', ['chief', 'master'], 'chief', 'master');
  await person('wb', ['worker'], null, 'worker');
  await person('wa', ['worker'], 'worker', null);
  await person('lost', ['master'], null, 'worker');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('мастер участка А, на участке Б работник', () => {
  it('на участке А видит всё и раздаёт, на участке Б чужих заявок не видит', async () => {
    const [mineA, otherB, ownB] = [await task('a'), await task('b', 'wb'), await task('b', 'master')];
    const seen = await listed('master');
    expect([seen.includes(mineA), seen.includes(ownB), seen.includes(otherB)]).toEqual([true, true, false]);
    expect((await ok('master', 'GET', `/tasks/${mineA}`)).applicantPhone).toBe(PHONE);
    expect((await ok('master', 'GET', `/tasks/${ownB}`)).applicantPhone).toBe(PHONE);
    for (const path of ['', '/history', '/notes', '/photos', '/reports']) expect(await status('master', 'GET', `/tasks/${otherB}${path}`)).toBe(404);
    expect(await status('master', 'POST', `/tasks/${mineA}/assign`, { assigneeId: ids.wa })).toBe(200);
  });

  it('счётчики считают те же заявки, что и список', async () => {
    const counts = await ok('master', 'GET', '/tasks/counts');
    const open = (await ok('master', 'GET', '/tasks?limit=100&status=new&status=assigned&status=in_progress')).total;
    expect(counts.open).toBe(open);
  });

  it('на участке Б прямым запросом не раздаёт, не заводит и чужое не выполняет', async () => {
    const [other, own] = [await task('b', 'wb'), await task('b', 'master')];
    expect(await status('master', 'POST', `/tasks/${own}/assign`, { assigneeId: ids.wb })).toBe(403);
    expect(await status('master', 'POST', `/tasks/${other}/complete`, { note: 'Готово' })).toBe(404);
    expect(await status('master', 'GET', `/tasks/workload?serviceId=${ids.b}`)).toBe(403);
    expect(await status('master', 'GET', `/tasks/workload?serviceId=${ids.a}`)).toBe(200);
    const input = { title: 'Проверка', address: { text: 'ул. Выдуманная, 2' } };
    expect(await status('master', 'POST', '/tasks', { ...input, workTypeId: ids.wt_b })).toBe(403);
    expect(await status('master', 'POST', '/tasks', { ...input, workTypeId: ids.wt_a })).toBe(201);
  });

  it('свою заявку участка Б берёт из очереди, начинает, пишет о ходе и выполняет', async () => {
    const id = await task('b');
    expect(await status('master', 'GET', `/tasks/${id}`)).toBe(404);
    expect(await status('master', 'POST', `/tasks/${id}/take`)).toBe(200);
    expect(await status('master', 'POST', `/tasks/${id}/start`)).toBe(200);
    expect(await status('master', 'POST', `/tasks/${id}/notes`, { text: 'Жду ключ' })).toBe(201);
    expect(await status('master', 'POST', `/tasks/${id}/complete`, { note: 'Готово' })).toBe(200);
  });

});

describe.skipIf(!url)('мастер участка А и люди участка Б', () => {
  it('график и сотрудников участка Б не видит и не меняет', async () => {
    expect(await status('master', 'POST', `/services/${ids.b}/duty`, shift('wb'))).toBe(403);
    expect(await status('master', 'POST', `/services/${ids.a}/duty`, shift('wa'))).toBe(201);
    const absence = (name: string) => ({ personId: ids[name], kind: 'vacation', startsAt: at(48 * HOUR), endsAt: at(72 * HOUR) });
    expect(await status('master', 'POST', '/absences', absence('wb'))).toBe(403);
    expect(await status('master', 'POST', '/absences', absence('wa'))).toBe(201);
    const people = (await ok('master', 'GET', '/people')).items.map((p: { id: string }) => p.id);
    expect([people.includes(ids.wa), people.includes(ids.wb)]).toEqual([true, false]);
    expect(await status('master', 'GET', `/people/${ids.wb}`)).toBe(404);
    expect((await ok('master', 'GET', '/services')).items).toHaveLength(2);
  });

  it('«кто я» называет службы, где право действует', async () => {
    expect(await grant('master', 'tasks.assign')).toEqual({ permission: 'tasks.assign', scope: 'service', serviceIds: [ids.a] });
    expect((await grant('master', 'services.view')).serviceIds.sort()).toEqual([ids.a, ids.b].sort());
    expect(await grant('wb', 'tasks.view')).toEqual({ permission: 'tasks.view', scope: 'own' });
    expect(await grant('dispatcher', 'tasks.assign')).toEqual({ permission: 'tasks.assign', scope: 'org' });
  });
});

describe.skipIf(!url)('начальник и совмещение должностей', () => {
  it('начальник участка А на участке Б не отменяет, не меняет карточки людей и не читает журнал', async () => {
    const [a, b] = [await task('a'), await task('b', 'wb')];
    expect(await status('chief', 'POST', `/tasks/${b}/cancel`, { reason: 'Повтор' })).toBe(404);
    expect(await status('chief', 'POST', `/tasks/${a}/cancel`, { reason: 'Повтор' })).toBe(200);
    expect(await status('chief', 'PATCH', `/people/${ids.wb}`, { name: 'Другое имя' })).toBe(404);
    expect(await status('chief', 'PATCH', `/people/${ids.wa}`, { name: 'Тест wa' })).toBe(200);
    expect(await status('chief', 'POST', `/services/${ids.b}/duty`, shift('wb'))).toBe(403);
    for (const right of ['journal.view', 'accounts.view', 'people.manage']) expect((await grant('chief', right)).serviceIds).toEqual([ids.a]);
  });

  it('начальнику помощь другой службе права выполнять заявки не прибавляет', async () => {
    const id = await task('b');
    expect(await status('chief', 'POST', `/tasks/${id}/take`)).toBe(403);
    expect(await grant('chief', 'tasks.complete')).toBeUndefined();
  });

  it('начальник участка А и мастер участка Б: в каждой службе своя роль', async () => {
    const [a, b] = [await task('a'), await task('b')];
    const seen = await listed('both');
    expect([seen.includes(a), seen.includes(b)]).toEqual([true, true]);
    expect(await status('both', 'POST', `/tasks/${b}/assign`, { assigneeId: ids.wb })).toBe(200);
    expect(await status('both', 'POST', `/tasks/${b}/cancel`, { reason: 'Повтор' })).toBe(403);
    expect(await status('both', 'POST', `/tasks/${a}/cancel`, { reason: 'Повтор' })).toBe(200);
  });

  it('роль мастера без должности мастера: остаются права работника', async () => {
    const [own, other] = [await task('b', 'lost'), await task('b')];
    expect(await listed('lost')).toEqual([own]);
    expect(await status('lost', 'POST', `/tasks/${other}/assign`, { assigneeId: ids.wb })).toBe(403);
    expect(await grant('lost', 'tasks.assign')).toBeUndefined();
    expect(await grant('lost', 'tasks.view')).toEqual({ permission: 'tasks.view', scope: 'own' });
  });
});

describe.skipIf(!url)('замещение и перевод', () => {
  it('замещение в службе, где человек работник, даёт права и снимается вместе с ним', async () => {
    const id = await task('b');
    const path = `/services/${ids.b}/stand-ins`;
    const s = await ok('hr', 'POST', path, { personId: ids.master, kind: 'deputy', reason, endsAt: at(24 * HOUR) });
    expect((await grant('master', 'tasks.assign')).serviceIds.sort()).toEqual([ids.a, ids.b].sort());
    expect(await status('master', 'POST', `/tasks/${id}/assign`, { assigneeId: ids.wb })).toBe(200);
    expect(await listed('master')).toContain(id);
    await ok('hr', 'POST', `${path}/${s.id}/end`, { reason });
    expect((await grant('master', 'tasks.assign')).serviceIds).toEqual([ids.a]);
    expect(await status('master', 'GET', `/tasks/${id}`)).toBe(404);
  });

  it('список несовпадений находит только ошибочную карточку', async () => {
    const list = await positionMismatches(t.appPool, orgId);
    expect(list).toEqual([{ personId: ids.lost, roles: ['master'], places: ['Участок Б: worker'], idle: ['master'], bare: [] }]);
  });

  it('смена должности меняет права сразу, без нового входа', async () => {
    const id = await task('b', 'wb');
    const move = (position: string) => ok('hr', 'PATCH', `/people/${ids.lost}`, { memberships: [{ serviceId: ids.b, position }], reason });
    await move('master');
    expect(await status('lost', 'GET', `/tasks/${id}`)).toBe(200);
    await move('worker');
    expect(await status('lost', 'GET', `/tasks/${id}`)).toBe(404);
  });
});
