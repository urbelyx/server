// P1a задания 0.3: две организации с одинаковыми внешними номерами и адресом; порядок закрытия звонка в СТЭК. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';

let t: TestDb;
interface Org { id: string; token: string; admin: string; disp: string }
const orgs: Org[] = [];
const now = Date.now();
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
let read = 50;
const HOUSE = { externalId: 'h1', address: { text: 'ул. Одинаковая, 12' }, active: true };

async function makeOrg(n: number): Promise<Org> {
  const admin = `admin${n}`;
  const disp = `disp${n}`;
  const id = await seedOrg(t, `Тест организация ${n}`, admin);
  const token = (await issueAgentKey(t.appPool, id, 'агент')).token;
  const service = (await t.api.call(admin, 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual', isDefault: true })).body.id;
  const person = (await t.api.call(admin, 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll(admin, person, disp);
  const workTypeId = (await t.api.call(admin, 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 120, serviceId: service })).body.id;
  await t.api.call(admin, 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ТЕЧЬ', workTypeId }] });
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: at(60), items: [HOUSE] }, token);
  return { id, token, admin, disp };
}

const push = (o: Org, externalId: string, state: string) => t.api.raw('POST', '/integration/calls', {
  connector: 'accounting', readAt: at(read--),
  items: [{ externalId, receivedAt: at(55), topicCode: 'ТЕЧЬ', text: `Текст ${o.disp}`, address: { text: HOUSE.address.text, houseExternalId: 'h1' }, state }],
}, o.token);
const tasks = async (o: Org, q = '') => (await t.api.call(o.disp, 'GET', `/tasks?limit=200${q}`)).body.items as { id: string; number: number; address: { houseId: string }; status: string; externalState: string; source: { externalId: string } }[];
const taskOf = async (o: Org, externalId: string) => (await tasks(o)).find((x) => x.source.externalId === `accounting:${externalId}`)!;

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgs.push(await makeOrg(1), await makeOrg(2));
});
afterAll(async () => t?.close());

describe.skipIf(!url)('две организации с одинаковыми номерами', () => {
  it('один и тот же внешний номер, адрес и номер заявки — две независимые задачи', async () => {
    for (const o of orgs) expect((await push(o, 'c1', 'transferred')).body).toMatchObject({ created: 1, rejected: [] });
    const [a, b] = [await taskOf(orgs[0]!, 'c1'), await taskOf(orgs[1]!, 'c1')];
    expect(a.number).toBe(b.number);
    expect(a.id).not.toBe(b.id);
    expect(a.address.houseId).not.toBe(b.address.houseId);
  });

  it('чужую заявку не открыть, не найти, не изменить; журнал и история раздельны', async () => {
    const [mine, other] = [orgs[0]!, orgs[1]!];
    const alien = await taskOf(other, 'c1');
    for (const path of ['', '/history', '/notes', '/photos']) {
      expect((await t.api.call(mine.disp, 'GET', `/tasks/${alien.id}${path}`)).status).toBe(404);
    }
    expect((await t.api.call(mine.disp, 'POST', `/tasks/${alien.id}/cancel`, { reason: 'Проверка' })).status).toBe(404);
    expect((await tasks(mine, `&q=${alien.number}`)).map((x) => x.id)).not.toContain(alien.id);
    expect(await tasks(mine, `&houseId=${alien.address.houseId}`)).toEqual([]);
    expect(JSON.stringify((await t.api.call(mine.admin, 'GET', '/journal')).body)).not.toContain(alien.id);
    expect((await taskOf(other, 'c1')).status).toBe('new');
  });
});

describe.skipIf(!url)('порядок закрытия звонка в СТЭК', () => {
  it('сначала передан, потом «закрыто диспетчером» — задача остаётся открытой даже с галочкой', async () => {
    const o = orgs[0]!;
    await push(o, 'late', 'transferred');
    await t.api.call(o.admin, 'PATCH', '/settings', { honorDispatcherClosed: true });
    await push(o, 'late', 'dispatcher_closed');
    expect(await taskOf(o, 'late')).toMatchObject({ status: 'new', externalState: 'dispatcher_closed' });
  });

  it('пришёл уже закрытым — закрыта у нас; снова открыли в СТЭК — у нас сама не открывается', async () => {
    const o = orgs[0]!;
    await push(o, 'early', 'dispatcher_closed');
    expect((await taskOf(o, 'early')).status).toBe('closed');
    await push(o, 'early', 'transferred');
    expect(await taskOf(o, 'early')).toMatchObject({ status: 'closed', externalState: 'transferred' });
    await t.api.call(o.admin, 'PATCH', '/settings', { honorDispatcherClosed: false });
  });

  it('повтор закрытия ничего не меняет и второй задачи не создаёт', async () => {
    const o = orgs[0]!;
    const before = (await tasks(o)).length;
    expect((await push(o, 'late', 'dispatcher_closed')).body).toMatchObject({ created: 0, unchanged: 1 });
    expect((await tasks(o)).length).toBe(before);
  });
});
