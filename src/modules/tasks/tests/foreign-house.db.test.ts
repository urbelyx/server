// Дома других организаций (решение владельца 23.12.2026): обычная заявка не идёт в ЖЭУ, аварийная передача сохраняется.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { placeOfHouse, setOwnSections, setScopeRules } from '../../houses/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { taskFromMessenger } from '../index.ts';

let t: TestDb;
let orgId: string;
let token: string;
const id: Record<string, string> = {};
const house: Record<string, string> = {};
const call = (n: string, m: string, p: string, b?: unknown) => t.api.call(n, m, p, b);
const at = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const h = (externalId: string, section: string, number: string, mark = '') => ({
  externalId, active: true, address: { text: `${section}, Участок 1, Выдуманная ул, д.${number}${mark}`, street: 'Выдуманная ул', number },
});
const HOUSES = [
  h('own', 'Район 1', '1'), h('ural', 'Район 2', '2'), h('uk', 'Район 8', '3'), h('two', 'Район 4', '7'),
  h('kom', 'Район 6 ООО "К"', '1'), h('old', 'Район 4', '5', ' не исп'), h('oldForeign', 'Район 9', '5'), h('lit', 'Район 8', '1а'),
];
let read = 50;
async function push(externalId: string, houseExternalId: string | null, extra: object = {}) {
  const items = [{
    externalId, receivedAt: at(9), topicCode: 'ЦО', text: 'течь', state: 'transferred', routedTo: 'ЖЭУ-1',
    address: { text: 'Выдуманная, 99', houseExternalId }, ...extra,
  }];
  const r = await t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: at(read--), items }, token);
  expect(r.body.rejected ?? []).toEqual([]);
  const { rows } = await t.admin.query(
    `select t.* from integration.calls c join core.tasks t on t.id = c.task_id where c.org_id = $1 and c.external_id = $2`, [orgId, externalId]);
  return rows[0];
}
const toDispatcher = (reason: string) => ({ service_id: id.disp, status: 'new', assignee_id: null, needs_attention: true, attention_reason: reason });

async function seed() {
  const svc = async (title: string, isDefault = false) =>
    (await call('admin', 'POST', '/services', { title, deliveryMode: 'via_master', isDefault })).body.id as string;
  id.disp = await svc('Диспетчерская', true);
  id.z1 = await svc('ЖЭУ-1');
  id.avar = await svc('Аварийная');
  id.heat = (await call('admin', 'POST', '/work-types', { code: 'heat', title: 'Отопление', dueMinutes: 4320, serviceId: id.avar })).body.id;
  id.hot = (await call('admin', 'POST', '/work-types', { code: 'hot', title: 'ГВС', dueMinutes: 4320 })).body.id;
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: at(60), items: HOUSES }, token);
  const { rows } = await t.admin.query(`select external_id e, house_id h from core.house_links where org_id = $1`, [orgId]);
  for (const r of rows) house[r.e] = r.h;
  // Как на 207: ЖЭУ стоит в карточке и у чужих домов.
  await call('admin', 'PUT', '/houses/services', { items: Object.values(house).map((houseId) => ({ houseId, serviceId: id.z1 })) });
  await call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ЦО', workTypeId: id.heat }] });
  await call('admin', 'PUT', '/integration/route-codes', {
    items: [{ connector: 'accounting', routedTo: 'ЖЭУ-1', serviceId: id.z1 }, { connector: 'accounting', routedTo: 'Аварийная', serviceId: id.avar, priority: true }],
  });
  const d = (await call('admin', 'POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'], memberships: [] })).body.id;
  await t.api.enroll('admin', d, 'disp');
}
const scope = (s: string[] | null) => withOrg(t.appPool, orgId, (db) => setOwnSections(db, orgId, s));
const block = (foreignToDispatcher: boolean) => withOrg(t.appPool, orgId, (db) => setScopeRules(db, orgId, { foreignToDispatcher }));

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест чужих домов');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await seed();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('звонки по домам других организаций', () => {
  it('свои разделы не заданы — всё как раньше: участок дома', async () => {
    expect(await push('before', 'uk')).toMatchObject({ service_id: id.z1, needs_attention: false });
    await scope(['Район 1', 'Район 4']);
  });

  it('запрет выключен (по умолчанию): чужой дом и дом без записи идут, как раньше; второй управляющей у дома нет — в своё ЖЭУ', async () => {
    expect(await push('off-uk', 'uk')).toMatchObject({ service_id: id.z1, needs_attention: false });
    expect(await push('off-none', null)).toMatchObject({ service_id: id.z1, needs_attention: false });
    expect(await push('off-kom', 'kom')).toMatchObject({ service_id: id.z1, needs_attention: false });
    await call('admin', 'POST', '/partners', { title: 'Вторая УК', kinds: ['management'], sections: ['Район 6 ООО "К"'] });
    expect(await push('off-kom2', 'kom')).toMatchObject(toDispatcher('house_unclear'));
    await block(true);
  });

  it('чужой дом: диспетчеру, хотя в СТЭК и в карточке стоит ЖЭУ', async () => {
    expect(await push('c-uk', 'uk')).toMatchObject(toDispatcher('foreign_house'));
    expect(await push('c-ural', 'ural')).toMatchObject(toDispatcher('foreign_house'));
    expect(await push('c-lit', 'lit')).toMatchObject(toDispatcher('foreign_house'));
  });

  it('авария чужого дома уходит в Аварийную, как раньше', async () => {
    expect(await push('c-avar', 'uk', { routedTo: 'Аварийная' })).toMatchObject({ service_id: id.avar, needs_attention: false });
  });

  it('свой дом — в своё ЖЭУ; с действующей записью второй управляющей — диспетчеру, дома не склеиваются', async () => {
    expect(await push('c-two', 'two')).toMatchObject({ service_id: id.z1, needs_attention: false });
    expect(await push('c-own', 'own')).toMatchObject(toDispatcher('house_unclear'));
    expect(await push('c-kom', 'kom')).toMatchObject({ ...toDispatcher('house_unclear'), house_id: house.kom });
  });

  it('своя запись «не исп.» или дом не найден — проверить, чей дом', async () => {
    expect(await push('c-old', 'oldForeign')).toMatchObject(toDispatcher('house_unclear'));
    expect(await push('c-none', null)).toMatchObject(toDispatcher('house_unclear'));
  });
});

describe.skipIf(!url)('другие входы и правки', () => {
  const create = (houseId: string, extra: object = {}) =>
    call('disp', 'POST', '/tasks', { workTypeId: id.hot, title: 'Проверка', address: { houseId, text: 'Выдуманная' }, ...extra });

  it('ручная заявка: без службы — диспетчеру; Аварийную выбрать можно, участок — нет', async () => {
    expect((await create(house.uk!)).body).toMatchObject({ serviceId: id.disp, attentionReason: 'foreign_house' });
    expect((await create(house.uk!, { serviceId: id.avar })).body).toMatchObject({ serviceId: id.avar, needsAttention: false });
    const refused = await create(house.uk!, { serviceId: id.z1 });
    expect([refused.status, refused.body.code]).toEqual([409, 'foreign_house']);
    expect((await create(house.own!, { serviceId: id.z1 })).body.code).toBe('house_unclear');
    expect((await create(house.two!)).body).toMatchObject({ serviceId: id.z1, needsAttention: false });
  });

  it('смена вида работ не уводит чужой дом в службу вида работ', async () => {
    const task = (await create(house.ural!)).body;
    const r = await call('disp', 'POST', `/tasks/${task.id}/classify`, { workTypeId: id.heat });
    expect(r.body).toMatchObject({ serviceId: id.disp, needsAttention: true, attentionReason: 'foreign_house', workTypeId: id.heat });
  });

  it('правка адреса: чужой → свой уходит в ЖЭУ, обратно — диспетчеру', async () => {
    const task = (await create(house.uk!)).body;
    const move = (houseId: string) => call('disp', 'PATCH', `/tasks/${task.id}`, { address: { houseId, text: 'Выдуманная' } });
    expect((await move(house.two!)).body).toMatchObject({ serviceId: id.z1, needsAttention: false, attentionReason: null });
    expect((await move(house.uk!)).body).toMatchObject({ serviceId: id.disp, attentionReason: 'foreign_house' });
    // Служба та же (диспетчер), меняется только причина.
    expect((await move(house.oldForeign!)).body).toMatchObject({ serviceId: id.disp, attentionReason: 'house_unclear' });
  });

  it('заявка из MAX (в том числе домовой чат чужого дома) — диспетчеру', async () => {
    const taskId = await withOrg(t.appPool, orgId, (db) => taskFromMessenger(db, orgId, null, {
      sourceId: 'max:1:1', receivedAt: at(1), workTypeId: id.heat!, fallbackTitle: '', text: 'течёт', address: { houseId: house.uk!, text: 'Выдуманная' }, applicantPhone: null,
    }));
    const { rows } = await t.admin.query(`select * from core.tasks where id = $1`, [taskId]);
    expect(rows[0]).toMatchObject(toDispatcher('foreign_house'));
  });

  it('словарь тем: разбор старой темы чужого дома оставляет задачу диспетчеру', async () => {
    await push('c-topic', 'uk', { topicCode: 'Новая тема' });
    const items = [{ connector: 'accounting', topicCode: 'ЦО', workTypeId: id.heat }, { connector: 'accounting', topicCode: 'Новая тема', workTypeId: id.heat }];
    expect((await call('admin', 'PUT', '/integration/topic-codes?applyToOpen=true', { items })).body.applied).toBe(1);
    const { rows } = await t.admin.query(`select t.* from integration.calls c join core.tasks t on t.id = c.task_id where c.org_id = $1 and c.external_id = 'c-topic'`, [orgId]);
    expect(rows[0]).toMatchObject({ ...toDispatcher('foreign_house'), work_type_id: id.heat });
  });

  it('участок чужого дома бот не называет', async () => {
    expect(await withOrg(t.appPool, orgId, (db) => placeOfHouse(db, house.uk!, null))).toEqual({ serviceId: null, attention: 'foreign_house' });
  });
});

describe.skipIf(!url)('передача между службами', () => {
  const reason = 'Стояк в подвале';
  const ask = (taskId: string) => call('chiefavar', 'POST', `/tasks/${taskId}/handovers`, { serviceId: id.z1, reason });
  const foreign = async () => (await call('disp', 'POST', '/tasks', {
    workTypeId: id.hot, title: 'Проверка', address: { houseId: house.uk, text: 'Выдуманная' }, serviceId: id.avar })).body.id as string;

  it('чужой дом в участок не попадёт ни просьбой, ни согласием, ни решением спора; свой попадёт', async () => {
    for (const [name, serviceId] of [['chiefavar', id.avar], ['chiefz', id.z1]] as const) {
      const p = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles: ['chief'], memberships: [{ serviceId, position: 'chief' }] })).body.id;
      await t.api.enroll('admin', p, name);
    }
    const task = await foreign();
    await block(true);
    expect(await ask(task)).toMatchObject({ status: 409, body: { code: 'foreign_house' } });
    await block(false);
    const asked = await ask(task);
    expect(asked).toMatchObject({ status: 201, body: { state: 'waiting' } });
    // Пока ждали ответа, запрет включили.
    await block(true);
    const step = (who: string, name: string, body?: object) => call(who, 'POST', `/handovers/${asked.body.id}/${name}`, body);
    expect(await step('chiefz', 'accept')).toMatchObject({ status: 409, body: { code: 'foreign_house' } });
    expect((await call('disp', 'GET', `/tasks/${task}`)).body).toMatchObject({ serviceId: id.avar, handover: { state: 'waiting' } });
    expect(await step('chiefz', 'decline', { reason: 'Дом не наш' })).toMatchObject({ status: 200, body: { state: 'dispute' } });
    expect(await step('disp', 'settle', { serviceId: id.z1, reason })).toMatchObject({ status: 409, body: { code: 'foreign_house' } });
    expect(await step('disp', 'settle', { serviceId: id.avar, reason })).toMatchObject({ status: 200, body: { state: 'settled' } });

    const own = (await call('disp', 'POST', '/tasks', {
      workTypeId: id.hot, title: 'Проверка', address: { houseId: house.two, text: 'Выдуманная' }, serviceId: id.avar })).body.id;
    const fine = await ask(own);
    expect(await call('chiefz', 'POST', `/handovers/${fine.body.id}/accept`)).toMatchObject({ status: 200, body: { state: 'accepted' } });
  });
});
