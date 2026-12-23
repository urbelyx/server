// Организации, договорённости, чей дом, «Предоставлены контакты» и «Передано другой организации». Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { setOwnSections, setScopeRules } from '../../houses/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let orgId: string;
const id: Record<string, string> = {};
const house: Record<string, string> = {};
const call = (n: string, m: string, p: string, b?: unknown) => t.api.call(n, m, p, b);
const day = (shift: number) => new Date(Date.now() + shift * 86_400_000).toISOString().slice(0, 10);
const h = (externalId: string, section: string, number: string) =>
  ({ externalId, active: true, address: { text: `${section}, Выдуманная ул, д.${number}`, street: 'Выдуманная ул', number } });

async function person(name: string, roles: string[], memberships: object[] = []) {
  const p = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', p, name);
}

async function seed() {
  // Проверки ставят много заявок на один дом — это не авария.
  await call('admin', 'PATCH', '/settings', { emergencyThreshold: 100 });
  const token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  const svc = async (title: string, isDefault = false) =>
    (await call('admin', 'POST', '/services', { title, deliveryMode: 'via_master', isDefault })).body.id as string;
  id.disp = await svc('Диспетчерская', true);
  id.z1 = await svc('ЖЭУ-1');
  id.avar = await svc('Аварийная');
  id.heat = (await call('admin', 'POST', '/work-types', { code: 'heat', title: 'Отопление', dueMinutes: 4320 })).body.id;
  id.door = (await call('admin', 'POST', '/work-types', { code: 'door', title: 'Домофон', dueMinutes: 4320 })).body.id;
  const items = [h('own', 'Район 1', '1'), h('dup', 'Район 6', '1'), h('uk', 'Район 8', '3'), h('uk2', 'Район 8', '4'), h('own2', 'Район 4', '7'), h('own3', 'Район 4', '8')];
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items }, token);
  const { rows } = await t.admin.query(`select external_id e, house_id h from core.house_links where org_id = $1`, [orgId]);
  for (const r of rows) house[r.e] = r.h;
  await call('admin', 'PUT', '/houses/services', { items: ['own', 'own2'].map((e) => ({ houseId: house[e], serviceId: id.z1 })) });
  await withOrg(t.appPool, orgId, async (db) => {
    await setOwnSections(db, orgId, ['Район 1', 'Район 4']);
    await setScopeRules(db, orgId, { foreignToDispatcher: true });
  });
  await person('disp', ['dispatcher']);
  await person('chief', ['chief'], [{ serviceId: id.z1, position: 'chief' }]);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест организаций');
  await seed();
});
afterAll(async () => t?.close());

const partner = (b: object) => call('admin', 'POST', '/partners', { kinds: ['management'], ...b });
const create = async (houseId: string, workTypeId = id.heat) =>
  (await call('disp', 'POST', '/tasks', { workTypeId, title: 'Проверка', address: { houseId, text: 'Выдуманная' } })).body;
const referral = (taskId: string, b: object) => call('disp', 'POST', `/tasks/${taskId}/referral`, { partnerId: id.uk, ...b });
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const agree = (b: object) => call('admin', 'POST', '/agreements',
  { partnerId: id.uk, performer: 'partner', houses: 'partner', basis: 'Выдуманный договор', validFrom: day(-10), ...b });

describe.skipIf(!url)('справочник организаций', () => {
  it('ведёт только администратор; без телефона можно; отметить непроверяемое нельзя', async () => {
    expect((await call('disp', 'POST', '/partners', { title: 'УК «Пример»', kinds: ['management'] })).status).toBe(403);
    const r = await partner({ title: 'УК «Пример»', sections: ['Район 8'] });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ phone: null, contactCheckedAt: null, active: true });
    id.uk = r.body.id;
    expect((await call('admin', 'PATCH', `/partners/${id.uk}`, { contactChecked: true })).status).toBe(400);
    expect(code(await partner({ title: 'ук «пример»' }))).toEqual([409, 'title_taken']);
    expect(code(await partner({ title: 'Другая', sections: ['район  8'] }))).toEqual([409, 'section_taken']);
    expect((await call('disp', 'GET', '/partners')).body.items).toHaveLength(1);
  });

  it('смена телефона снимает отметку «проверен»; телефона нет в журнале', async () => {
    const patch = (b: object) => call('admin', 'PATCH', `/partners/${id.uk}`, b);
    expect((await patch({ phone: '0-00-00', contactChecked: true })).body.contactCheckedAt).not.toBeNull();
    expect((await patch({ note: 'заметка' })).body.contactCheckedAt).not.toBeNull();
    expect((await patch({ phone: '0-00-01' })).body.contactCheckedAt).toBeNull();
    const { rows } = await t.admin.query(`select details::text d from audit.journal where org_id = $1 and object_type = 'partner'`, [orgId]);
    expect(rows.map((r) => r.d).join()).not.toMatch(/0-00-0|заметка/);
  });
});

describe.skipIf(!url)('чей дом', () => {
  const owner = (who: string, houseId: string, b: object) => call(who, 'POST', `/houses/${houseId}/owner`, { basis: 'Проверено по договору', ...b });
  const standing = async (houseId: string) => (await call('disp', 'GET', `/houses/${houseId}/standing`)).body;

  it('функций у организации несколько или ни одной; неизвестную функцию не принять', async () => {
    const r = await partner({ title: 'Расчёты и вода', kinds: ['supply', 'billing'], sections: ['Район 6'] });
    expect(r.body.kinds).toEqual(['supply', 'billing']);
    id.six = r.body.id;
    expect((await call('admin', 'PATCH', `/partners/${id.six}`, { kinds: [] })).body.kinds).toEqual([]);
    expect((await call('admin', 'PATCH', `/partners/${id.six}`, { kinds: ['boss'] })).status).toBe(400);
  });

  it('запись другой организации видна в карточке и заявке не мешает, пока она не управляющая', async () => {
    const s = await standing(house.own!);
    expect(s).toMatchObject({ kind: 'own', serviceId: id.z1 });
    expect(s.records.map((x: { role: string; live: boolean; partner: { id: string } | null }) => [x.role, x.live, x.partner?.id ?? null]).sort())
      .toEqual([['other', true, id.six], ['own', true, null]]);
    expect(await create(house.dup!)).toMatchObject({ serviceId: id.z1, needsAttention: false });
    await call('admin', 'PATCH', `/partners/${id.six}`, { kinds: ['management', 'billing'] });
    expect(await create(house.own!)).toMatchObject({ serviceId: id.disp, attentionReason: 'house_unclear' });
  });

  it('чужой — организация по разделу; своя запись и запись другой управляющей — неясно', async () => {
    expect(await standing(house.uk!)).toMatchObject({ kind: 'foreign', source: 'records', serviceId: null, partner: { id: id.uk }, history: [] });
    expect(await standing(house.own!)).toMatchObject({ kind: 'unclear', partner: null });
  });

  it('решает диспетчер, начальник участка — нет; решение действует на все записи адреса, история остаётся', async () => {
    expect((await owner('chief', house.own!, { kind: 'own' })).status).toBe(403);
    expect((await owner('disp', house.dup!, { kind: 'partner', partnerId: id.uk })).body).toMatchObject({ kind: 'foreign', source: 'decision' });
    expect(await standing(house.own!)).toMatchObject({ kind: 'foreign', partner: { id: id.uk } });
    expect((await owner('disp', house.own!, { kind: 'own' })).body).toMatchObject({ kind: 'own', serviceId: id.z1 });
    const s = await standing(house.dup!);
    expect(s.history.map((x: { kind: string; validTo: string | null }) => [x.kind, x.validTo !== null])).toEqual([['own', false], ['partner', true]]);
    expect(s.history[0]).toMatchObject({ createdByName: 'Тест disp', basis: 'Проверено по договору' });
    expect(await create(house.dup!)).toMatchObject({ serviceId: id.z1, needsAttention: false });
  });

  it('начало раньше прежнего решения и в будущем — отказ; решение можно снять', async () => {
    expect(code(await owner('disp', house.own!, { kind: 'partner', partnerId: id.uk, validFrom: `${day(-5)}T00:00:00Z` }))).toEqual([409, 'bad_period']);
    expect((await owner('disp', house.own!, { kind: 'own', validFrom: `${day(5)}T00:00:00Z` })).status).toBe(400);
    expect((await owner('disp', house.own!, { kind: 'by_records' })).body).toMatchObject({ kind: 'unclear', source: 'records' });
    expect(code(await owner('disp', house.own!, { kind: 'by_records' }))).toEqual([409, 'no_decision']);
  });

  it('два решения одновременно: действует одно, оба в истории', async () => {
    const both = await Promise.all([owner('disp', house.own!, { kind: 'own' }), owner('disp', house.dup!, { kind: 'own' })]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const open = (await standing(house.own!)).history.filter((x: { validTo: string | null }) => x.validTo === null);
    expect(open).toHaveLength(1);
  });
});

describe.skipIf(!url)('контакты и передача', () => {
  it('контакты — только проверенные; результат отдельный, задача закрыта не как ремонт', async () => {
    const task = await create(house.uk!);
    expect(task).toMatchObject({ attentionReason: 'foreign_house', referral: null });
    expect(code(await referral(task.id, { kind: 'contacts' }))).toEqual([409, 'contact_not_checked']);
    await call('admin', 'PATCH', `/partners/${id.uk}`, { contactChecked: true, hours: 'пн–пт' });
    const r = await referral(task.id, { kind: 'contacts', expectedVersion: task.version });
    expect(r.body).toMatchObject({
      status: 'closed', resolution: 'contacts_given', needsAttention: false,
      referral: { kind: 'contacts', partnerTitle: 'УК «Пример»', phone: '0-00-01', acceptedBy: null, byName: 'Тест disp' },
    });
    expect(code(await referral(task.id, { kind: 'contacts' }))).toEqual([409, 'bad_status']);
    expect((await call('disp', 'GET', '/tasks?resolution=contacts_given')).body.total).toBe(1);
    expect((await call('disp', 'GET', '/tasks?resolution=repair')).body.total).toBe(0);
  });

  it('передача — только по договорённости на этот вид работ и с тем, кто принял', async () => {
    const pass = { kind: 'passed', acceptedBy: 'Выдуманный Сотрудник' };
    const task = await create(house.uk!);
    expect(code(await referral(task.id, pass))).toEqual([409, 'no_agreement']);
    const a = (await agree({ workTypeIds: [id.door], referralAllowed: true })).body;
    expect(code(await referral(task.id, pass))).toEqual([409, 'no_agreement']);
    const door = await create(house.uk!, id.door);
    expect((await referral(door.id, { kind: 'passed' })).status).toBe(400);
    expect((await referral(door.id, pass)).body).toMatchObject({ resolution: 'passed_to_partner', referral: { kind: 'passed', acceptedBy: 'Выдуманный Сотрудник' } });
    const { rows } = await t.admin.query(`select details::text d from audit.journal where object_id = $1 and action = 'tasks.referral'`, [door.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].d).not.toContain('Выдуманный');
    // Договорённость закончилась вчера — передавать по ней больше нельзя.
    expect((await call('admin', 'POST', `/agreements/${a.id}/end`, { validTo: day(-2) })).body.validTo).toBe(day(-2));
    expect(code(await referral((await create(house.uk!, id.door)).id, pass))).toEqual([409, 'no_agreement']);
  });

  it('«закрыть без выезда» эти результаты не ставит; возможную аварию передать нельзя', async () => {
    const task = await create(house.uk2!);
    expect((await call('disp', 'POST', `/tasks/${task.id}/resolve`, { kind: 'contacts_given', note: 'x' })).status).toBe(400);
    await t.admin.query(`update core.tasks set emergency_group = gen_random_uuid() where id = $1`, [task.id]);
    expect(code(await referral(task.id, { kind: 'contacts' }))).toEqual([409, 'emergency_task']);
  });
});

describe.skipIf(!url)('наш дом без участка', () => {
  const noArea = { serviceId: '', needsAttention: true, attentionReason: 'no_area', status: 'new' };

  it('заявка у диспетчера, чтобы он определил ЖЭУ; дом наш; контакты другой организации дать нельзя', async () => {
    noArea.serviceId = id.disp!;
    // У вида работ своя служба без «важнее участка» — участок всё равно определяет диспетчер.
    await call('admin', 'PATCH', `/work-types/${id.door}`, { serviceId: id.avar });
    const task = await create(house.own3!, id.door);
    expect(task).toMatchObject(noArea);
    expect((await call('disp', 'GET', `/houses/${house.own3}/standing`)).body).toMatchObject({ kind: 'own', serviceId: null });
    expect(code(await referral(task.id, { kind: 'contacts' }))).toEqual([409, 'own_house']);
    const moved = await call('disp', 'POST', `/tasks/${task.id}/transfer`, { serviceId: id.z1, reason: 'Дом ведёт ЖЭУ-1' });
    expect(moved.body).toMatchObject({ serviceId: id.z1, attentionReason: null, needsAttention: false });
    await call('admin', 'PATCH', `/work-types/${id.door}`, { serviceId: null });
  });

  it('звонок: участок из СТЭК — не подтверждение; авария и неизвестная тема — по своим правилам', async () => {
    const token = (await issueAgentKey(t.appPool, orgId, 'звонки')).token;
    await call('admin', 'PUT', '/integration/topic-codes', { items: [{ connector: 'accounting', topicCode: 'ЦО', workTypeId: id.heat }] });
    await call('admin', 'PUT', '/integration/route-codes', { items: [
      { connector: 'accounting', routedTo: 'ЖЭУ-1', serviceId: id.z1 }, { connector: 'accounting', routedTo: 'Аварийная', serviceId: id.avar, priority: true }] });
    const c = (externalId: string, topicCode: string, routedTo: string) => ({ externalId, topicCode, routedTo, text: 'проверка', state: 'transferred',
      receivedAt: new Date().toISOString(), address: { text: 'Выдуманная, 8', houseExternalId: 'own3' } });
    const items = [c('n1', 'ЦО', 'ЖЭУ-1'), c('n2', 'ЦО', 'Аварийная'), c('n3', 'НЕТ', 'ЖЭУ-1')];
    await t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: new Date().toISOString(), items }, token);
    const { rows } = await t.admin.query(
      `select c.external_id e, t.service_id s, t.attention_reason r from integration.calls c join core.tasks t on t.id = c.task_id where c.org_id = $1 order by 1`, [orgId]);
    expect(rows).toEqual([{ e: 'n1', s: id.disp, r: 'no_area' }, { e: 'n2', s: id.avar, r: null }, { e: 'n3', s: id.disp, r: 'unknown_topic' }]);
  });
});

describe.skipIf(!url)('одна наша служба на домах другой организации', () => {
  it('по договорённости заявка идёт нашей службе — только на свой вид работ, точная важнее общей', async () => {
    expect((await agree({ performer: 'us', serviceId: id.z1, workTypeIds: [id.heat] })).status).toBe(201);
    expect(await create(house.uk2!)).toMatchObject({ serviceId: id.z1, needsAttention: false });
    expect(await create(house.uk2!, id.door)).toMatchObject({ serviceId: id.disp, attentionReason: 'foreign_house' });
    await agree({ performer: 'us', serviceId: id.avar, houses: 'listed', houseIds: [house.uk2], workTypeIds: [id.heat] });
    expect(await create(house.uk2!)).toMatchObject({ serviceId: id.avar });
    expect(await create(house.uk!)).toMatchObject({ serviceId: id.z1 });
    const s = (await call('disp', 'GET', `/houses/${house.uk2}/standing?workTypeId=${id.heat}`)).body;
    expect(s).toMatchObject({ kind: 'foreign', serviceId: null, partner: { id: id.uk } });
    expect(s.serving).toHaveLength(2);
  });

  it('две равные договорённости на один вид работ — диспетчеру, службу он выбирает сам; другие виды работ не задеты', async () => {
    const spec = { performer: 'us', houses: 'listed', houseIds: [house.uk2], workTypeIds: [id.heat] };
    const b = (await agree({ ...spec, serviceId: id.z1 })).body;
    const task = await create(house.uk2!);
    expect(task).toMatchObject({ serviceId: id.disp, status: 'new', needsAttention: true, attentionReason: 'work_conflict' });
    expect(await create(house.uk!)).toMatchObject({ serviceId: id.z1 });
    const moved = await call('disp', 'POST', `/tasks/${task.id}/transfer`, { serviceId: id.z1, reason: 'Проверено' });
    expect(moved.body).toMatchObject({ serviceId: id.z1, needsAttention: false });
    await call('admin', 'POST', `/agreements/${b.id}/end`, { validTo: day(-2) });
    expect(await create(house.uk2!)).toMatchObject({ serviceId: id.avar });
  });

  it('точная «работает другая организация» важнее общей «работаем мы»', async () => {
    const a = (await agree({ houses: 'listed', houseIds: [house.uk], workTypeIds: [id.heat] })).body;
    expect(await create(house.uk!)).toMatchObject({ attentionReason: 'foreign_house' });
    await call('admin', 'POST', `/agreements/${a.id}/end`, { validTo: day(-2) });
  });

  it('неверные договорённости не записываются', async () => {
    expect((await agree({ serviceId: id.z1 })).status).toBe(400);
    expect((await agree({ houses: 'listed' })).status).toBe(400);
    expect((await agree({ validTo: day(-20) })).status).toBe(400);
    expect((await agree({ houses: 'listed', houseIds: ['00000000-0000-4000-8000-000000000000'] })).status).toBe(400);
  });
});

describe.skipIf(!url)('свой дом: службу можно задать для вида работ и срока', () => {
  const ours = (b: object) => agree({ partnerId: null, performer: 'us', serviceId: id.avar, houses: 'listed', houseIds: [house.own2], workTypeIds: [id.door], ...b });

  it('свой вид работ идёт указанной службе, остальное — участку; после срока всё как раньше', async () => {
    const a = await ours({});
    expect(a.body).toMatchObject({ partnerId: null, partnerTitle: null, serviceId: id.avar });
    expect(await create(house.own2!, id.door)).toMatchObject({ serviceId: id.avar, needsAttention: false });
    expect(await create(house.own2!)).toMatchObject({ serviceId: id.z1 });
    // На чужой дом запись своей организации не действует.
    expect(await create(house.uk!, id.door)).toMatchObject({ attentionReason: 'foreign_house' });
    const s = (await call('disp', 'GET', `/houses/${house.own2}/standing?workTypeId=${id.door}`)).body;
    expect(s).toMatchObject({ kind: 'own', serviceId: id.z1, serving: [{ id: a.body.id }] });
    await call('admin', 'POST', `/agreements/${a.body.id}/end`, { validTo: day(-2) });
    expect(await create(house.own2!, id.door)).toMatchObject({ serviceId: id.z1 });
  });

  it('договорённость с другой организацией свой дом не перехватывает', async () => {
    const a = (await ours({ partnerId: id.uk, workTypeIds: null })).body;
    expect(await create(house.own2!)).toMatchObject({ serviceId: id.z1 });
    await call('admin', 'POST', `/agreements/${a.id}/end`, { validTo: day(0) });
  });

  it('без службы, с чужим исполнителем или «домами организации» не записывается', async () => {
    expect((await ours({ serviceId: null })).status).toBe(400);
    expect((await ours({ performer: 'partner', serviceId: null })).status).toBe(400);
    expect((await ours({ houses: 'partner', houseIds: [] })).status).toBe(400);
  });
});
