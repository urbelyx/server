import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Перевод сотрудника: отработанные смены остаются, будущие убираются только по подтверждению.
let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
// Одно «сейчас» на весь прогон: иначе проверка падает, когда между созданием смены и сверкой сменилась секунда.
const NOW = Math.floor(Date.now() / 1000) * 1000;
const at = (h: number) => new Date(NOW + h * 3600_000).toISOString();
const DUTY = () => `/services/${ids.old}/duty`;
const month = () => `${DUTY()}?from=${at(-400)}&to=${at(400)}`;
const move = (id: string, body: object = {}) =>
  call('admin', 'PATCH', `/people/${id}`, { memberships: [{ serviceId: ids.next, position: 'worker' }], reason: 'Приказ', ...body });
const shift = async (personId: string, from: number, to: number) => call('admin', 'POST', DUTY(), { personId, startsAt: at(from), endsAt: at(to) });
const hire = async (name: string) =>
  (await call('admin', 'POST', '/people', { name, roles: ['worker'], memberships: [{ serviceId: ids.old, position: 'worker' }] })).body.id as string;
const ofPerson = async (id: string) =>
  (await call('chief', 'GET', month())).body.items.filter((s: { personId: string }) => s.personId === id) as { startsAt: string; endsAt: string; personName: string }[];

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  ids.org = await seedOrg(t, 'Тест перевод');
  const svc = async (title: string) => (await call('admin', 'POST', '/services', { title, deliveryMode: 'on_duty' })).body.id;
  ids.old = await svc('Прежняя');
  ids.next = await svc('Новая');
  ids.chief = (await call('admin', 'POST', '/people', { name: 'Тест Начальник', roles: ['chief'], memberships: [{ serviceId: ids.old, position: 'chief' }] })).body.id;
  await t.api.enroll('admin', ids.chief, 'chief');
});
afterAll(async () => t?.close());

describe.skipIf(!url)('перевод сотрудника и его смены', () => {
  it('с одними прошлыми сменами переводится сразу, прежняя служба видит их с именем', async () => {
    const id = await hire('Тест Прошлый');
    await shift(id, -48, -36);
    expect((await move(id)).body.memberships).toEqual([{ serviceId: ids.next, position: 'worker' }]);
    expect(await ofPerson(id)).toMatchObject([{ personName: 'Тест Прошлый', endsAt: at(-36) }]);
    expect((await shift(id, 24, 36)).status).toBe(409);
    const mate = await hire('Тест Сосед');
    await t.api.enroll('admin', mate, 'mate');
    const seen = (await call('mate', 'GET', month())).body.items;
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toHaveProperty('personName');
  });

  it('впереди есть смены: без подтверждения отказ, и ничего не меняется', async () => {
    const id = await hire('Тест Будущий');
    await shift(id, -48, -36);
    await shift(id, 24, 36);
    expect(await move(id)).toMatchObject({ status: 409, body: { code: 'shifts_ahead' } });
    expect((await call('admin', 'GET', `/people/${id}`)).body.memberships).toEqual([{ serviceId: ids.old, position: 'worker' }]);
    expect(await ofPerson(id)).toHaveLength(2);
  });

  it('с подтверждением: будущая убрана, идущая закончена сейчас, прошлая цела', async () => {
    const id = await hire('Тест Идущий');
    await shift(id, -48, -36);
    await shift(id, -2, 6);
    await shift(id, 24, 36);
    expect((await move(id, { removeShifts: true })).status).toBe(200);
    const left = await ofPerson(id);
    expect(left).toHaveLength(2);
    expect(left[0]!.endsAt).toBe(at(-36));
    expect(Math.abs(Date.parse(left[1]!.endsAt) - Date.now())).toBeLessThan(10_000);
    expect((await call('admin', 'GET', `${DUTY()}/now`)).body.items.map((s: { personId: string }) => s.personId)).not.toContain(id);
    const log = (await call('admin', 'GET', '/journal?action=duty.moved_away')).body.items;
    expect(log[0]).toMatchObject({ objectId: id, details: { serviceIds: [ids.old], removed: 1, cut: 1 } });
  });

});

describe.skipIf(!url)('перевод: возврат и одновременные действия', () => {
  it('вернулся в прежнюю службу: смены те же, новые ставятся', async () => {
    const id = await hire('Тест Вернулся');
    await shift(id, -48, -36);
    await move(id);
    expect((await call('admin', 'PATCH', `/people/${id}`, { memberships: [{ serviceId: ids.old, position: 'worker' }], reason: 'Приказ' })).status).toBe(200);
    expect((await shift(id, 24, 36)).status).toBe(201);
    expect(await ofPerson(id)).toHaveLength(2);
  });

  it('перевод и новая смена одновременно: в прежней службе не остаётся смены впереди', async () => {
    for (let i = 0; i < 5; i++) {
      const id = await hire(`Тест Гонка ${i}`);
      const [moved, added] = await Promise.all([move(id), shift(id, 24, 36)]);
      expect([[200, 409], [409, 201]]).toContainEqual([moved.status, added.status]);
      expect(await ofPerson(id)).toHaveLength(added.status === 201 ? 1 : 0);
    }
  });
});
