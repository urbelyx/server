import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let token: string;
let orgId: string;
const ids: Record<string, string> = {};
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const disp = (method: string, path: string, body?: unknown) => t.api.call('dispatcher', method, path, body);
const now = Date.now();
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();
const call = (externalId: string, extra: object = {}) => ({
  externalId, receivedAt: at(10), topicCode: 'ТЕЧЬ', text: 'Течёт в подвале', applicantPhone: '+70000000000',
  address: { text: 'ул. Выдуманная, 1', houseExternalId: 'h1' }, state: 'transferred', ...extra,
});
let readMin = 5;
const pushCalls = (items: object[]) =>
  t.api.raw('POST', '/integration/calls', { connector: 'accounting', readAt: at(readMin--), items }, token);
const taskOf = async (externalId: string) => {
  const { rows } = await t.admin.query(`select task_id from integration.calls where org_id = $1 and external_id = $2`, [orgId, externalId]);
  return (await disp('GET', `/tasks/${rows[0].task_id}`)).body;
};

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест звонков');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  const svc = async (title: string, isDefault = false) =>
    (await admin('POST', '/services', { title, deliveryMode: 'via_master', isDefault })).body.id as string;
  ids.zheu = await svc('ЖЭУ 1', true);
  ids.emergency = await svc('Аварийная');
  const d = (await admin('POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'], memberships: [] })).body.id;
  await t.api.enroll('admin', d, 'dispatcher');
  ids.leak = (await admin('POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 120, serviceId: ids.zheu })).body.id;
  const house = { externalId: 'h1', address: { text: 'ул. Выдуманная, 1' }, active: true };
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: at(60), items: [house] }, token);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('словари тем и служб', () => {
  it('администратор задаёт словари; повтор кода и чужой вид работ отклоняются', async () => {
    const topics = { items: [{ connector: 'accounting', topicCode: 'течь', workTypeId: ids.leak }] };
    expect((await admin('PUT', '/integration/topic-codes', topics)).body.items).toHaveLength(1);
    const dup = { items: [...topics.items, { ...topics.items[0], topicCode: 'ТЕЧЬ ' }] };
    expect((await admin('PUT', '/integration/topic-codes', dup)).status).toBe(400);
    const bad = { items: [{ connector: 'accounting', routedTo: 'АДС', serviceId: '00000000-0000-4000-8000-000000000000' }] };
    expect((await admin('PUT', '/integration/route-codes', bad)).status).toBe(400);
    const routes = { items: [{ connector: 'accounting', routedTo: 'АДС', serviceId: ids.emergency }] };
    expect((await admin('GET', '/integration/route-codes')).body.items).toEqual([]);
    expect((await admin('PUT', '/integration/route-codes', routes)).status).toBe(200);
  });
});

describe.skipIf(!url)('задачи из звонков', () => {
  it('известная тема: вид работ, служба по коду, срок наш, телефон и текст в задаче', async () => {
    const r = await pushCalls([call('c1', { routedTo: 'АДС', externalDueAt: at(-4320) })]);
    expect(r.body).toMatchObject({ received: 1, created: 1, rejected: [] });
    const task = await taskOf('c1');
    expect(task).toMatchObject({
      workTypeId: ids.leak, serviceId: ids.emergency, status: 'new', description: 'Течёт в подвале',
      applicantPhone: '+70000000000', source: { kind: 'call', externalId: 'accounting:c1' },
    });
    expect(task.address.houseId).toBeTruthy();
    expect(Date.parse(task.dueAt)).toBe(Date.parse(at(10)) + 120 * 60_000);
    expect(task.externalDueAt).toBeTruthy();
  });

  it('повтор того же звонка не дублирует задачу', async () => {
    const r = await pushCalls([call('c1', { routedTo: 'АДС', externalDueAt: at(-4320) })]);
    expect(r.body).toMatchObject({ created: 0, unchanged: 1 });
  });

  it('второй звонок по тому же дому — своя задача, ничего не склеивается', async () => {
    await pushCalls([call('c2')]);
    const [one, two] = [await taskOf('c1'), await taskOf('c2')];
    expect(two.id).not.toBe(one.id);
    expect(two.emergencyGroup).toBeNull();
  });

  it('закрыто диспетчером (устная передача) — задача создаётся открытой, не закрывается', async () => {
    await pushCalls([call('c3', { topicCode: 'ЭЛ', topicText: 'Нет света', address: { text: 'ул. Другая, 2' }, state: 'dispatcher_closed' })]);
    const task = await taskOf('c3');
    expect(task).toMatchObject({ status: 'new', workTypeId: null, needsAttention: true, attentionReason: 'unknown_topic', title: 'Нет света' });
  });

  it('неизвестную тему диспетчер указывает вручную — срок и доставка заново', async () => {
    const task = await taskOf('c3');
    expect((await admin('POST', `/tasks/${task.id}/classify`, { workTypeId: ids.leak })).status).toBe(403);
    const done = await disp('POST', `/tasks/${task.id}/classify`, { workTypeId: ids.leak });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ workTypeId: ids.leak, serviceId: ids.zheu, needsAttention: false, attentionReason: null });
    expect((await disp('POST', `/tasks/${task.id}/classify`, { workTypeId: ids.leak })).status).toBe(200);
  });

  it('отменили во внешней системе — только показываем рядом, задача остаётся; плохая запись не валит пачку', async () => {
    const r = await pushCalls([call('c1', { routedTo: 'АДС', state: 'cancelled' }), call('c4', { receivedAt: 'вчера' })]);
    expect(r.body).toMatchObject({ updated: 1, rejected: [expect.objectContaining({ externalId: 'c4', code: 'invalid' })] });
    expect(await taskOf('c1')).toMatchObject({ status: 'new', externalState: 'cancelled' });
    // Непринятый звонок не пропадает: о нём короткая заявка диспетчеру.
    expect(await taskOf('c4')).toMatchObject({ status: 'new', title: 'Непринятый звонок', attentionReason: 'unknown_topic' });
  });

});

describe.skipIf(!url)('когда задача из звонка сразу закрыта', () => {
  it('галочка «учитывать закрыто диспетчером»: такая задача создаётся уже закрытой', async () => {
    expect((await admin('GET', '/settings')).body).toMatchObject({ honorDispatcherClosed: false, emergencyThreshold: 3, emergencyWindowMinutes: 60, secondFactorRoles: [], messengerLogin: false, aiSuggestions: false, residentReplies: false, residentAi: false, residentAccounts: false, meterReminders: false, readingsExport: false, houseChats: false, houseChatReporters: 3, houseChatHazardReporters: 2, houseChatWindowMinutes: 120, houseChatDailyTasks: 3, botHours: { mode: 'always' } });
    expect((await disp('PATCH', '/settings', { honorDispatcherClosed: true })).status).toBe(403);
    expect((await admin('PATCH', '/settings', { honorDispatcherClosed: true })).body.honorDispatcherClosed).toBe(true);
    await pushCalls([call('c5', { address: { text: 'ул. Третья, 3' }, state: 'dispatcher_closed' })]);
    expect((await taskOf('c5')).status).toBe('closed');
    await admin('PATCH', '/settings', { honorDispatcherClosed: false });
  });

  it('плановые работы: черновик оповещения по дому, а не задача', async () => {
    const ppr = (await admin('POST', '/work-types', { code: 'ppr', title: 'Плановые работы', dueMinutes: 60, notification: true })).body;
    expect(ppr.notification).toBe(true);
    await admin('PUT', '/integration/topic-codes', { items: [
      { connector: 'accounting', topicCode: 'течь', workTypeId: ids.leak },
      { connector: 'accounting', topicCode: 'ППР', workTypeId: ppr.id },
    ] });
    await pushCalls([call('c6', { topicCode: 'ппр', text: 'Отключение ГВС' })]);
    const { rows } = await t.admin.query(
      `select task_id, notice_id from integration.calls where org_id = $1 and external_id = 'c6'`, [orgId]);
    expect(rows[0].task_id).toBeNull();
    const notices = (await disp('GET', '/notices')).body.items;
    expect(notices).toEqual([expect.objectContaining({
      id: rows[0].notice_id, title: 'Плановые работы', text: 'Отключение ГВС', status: 'draft',
    })]);
  });

  it('обращения по одному дому за час, и непринятое тоже, — «возможная авария»: одна группа, подъём срочно', async () => {
    await pushCalls([call('c7', { receivedAt: at(20) })]);
    // c4 программа не приняла, но это такое же обращение из этого дома: оно в общем счёте.
    const tasks = [await taskOf('c1'), await taskOf('c2'), await taskOf('c4'), await taskOf('c7')];
    const group = tasks[0].emergencyGroup;
    expect(group).toBeTruthy();
    for (const x of tasks) expect(x).toMatchObject({ emergencyGroup: group, escalationLevel: 2 });
    const list = (await disp('GET', '/tasks?emergency=true')).body.items.map((x: { id: string }) => x.id);
    expect(list.sort()).toEqual(tasks.map((x) => x.id).sort());
  });

  it('пачка новых звонков по аварийному дому входит в ту же группу и не меняет прежние заявки', async () => {
    const before = await taskOf('c1');
    await pushCalls(Array.from({ length: 20 }, (_, i) => call(`many${i}`, { receivedAt: at(20) })));
    expect(await taskOf('many19')).toMatchObject({ emergencyGroup: before.emergencyGroup, escalationLevel: 2 });
    // Прежняя версия карточки годится: каждый звонок не переписывает все заявки дома.
    expect((await taskOf('c1')).version).toBe(before.version);
  });

  it('в копии звонков нет телефона и текста', async () => {
    const cols = await t.admin.query(
      `select column_name from information_schema.columns where table_schema = 'integration' and table_name = 'calls'`);
    const names = cols.rows.map((r) => r.column_name);
    expect(names).not.toContain('applicant_phone');
    expect(names).not.toContain('text');
  });
});
