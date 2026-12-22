// Договор 0.34.0 (просьбы панели): правка адреса и описания заявки, снятие блокировки входа, неотправленные жителям.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const RUN = Date.now().toString(36);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

/** Дом из «СТЭК» с закреплённой службой участка. */
async function house(n: string, serviceId: string, agent: string) {
  const item = { externalId: `ed-${RUN}-${n}`, address: { text: `ул. Правочная-${RUN}, ${n}` }, active: true };
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: [item] }, agent);
  const { rows } = await t.admin.query(`select house_id from core.house_links where org_id = $1 and external_id = $2`, [ids.org, item.externalId]);
  await call('admin', 'PUT', '/houses/services', { items: [{ houseId: rows[0].house_id, serviceId }] });
  return { houseId: rows[0].house_id as string, text: item.address.text };
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  ids.org = await seedOrg(t, 'Тест правки заявки');
  const svc = async (title: string) => (await call('admin', 'POST', '/services', { title, deliveryMode: 'manual' })).body.id as string;
  ids.z1 = await svc('ЖЭУ 1');
  ids.z2 = await svc('ЖЭУ 2');
  ids.w = await person('worker', ['worker'], [{ serviceId: ids.z1, position: 'worker' }]);
  await person('chief', ['chief'], [{ serviceId: ids.z1, position: 'chief' }]);
  await person('chief2', ['chief'], [{ serviceId: ids.z2, position: 'chief' }]);
  await person('dispatcher', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: `ed${RUN}`, title: 'Течь', dueMinutes: 120, serviceId: ids.z1 })).body.id;
  const agent = (await issueAgentKey(t.appPool, ids.org, 'агент')).token;
  Object.assign(ids, { agent });
});
afterAll(async () => t?.close());

const create = async (address: object, description = 'Капает') =>
  (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address, description })).body;
const patch = (who: string, id: string, body: object) => call(who, 'PATCH', `/tasks/${id}`, body);

describe.skipIf(!url)('правка заявки', () => {
  it('адрес и описание: версия растёт, старая версия — 409, история «было → стало» без текста описания', async () => {
    const task = await create({ text: 'ул. Опечатка, 3', premise: '5' });
    const r = await patch('dispatcher', task.id, { address: { text: 'ул. Верная, 3', premise: 'кв. 6' }, description: 'Течёт', expectedVersion: 1 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ version: 2, description: 'Течёт', address: { text: 'ул. Верная, 3', premise: 'кв. 6' } });
    expect((await patch('dispatcher', task.id, { description: 'Ещё', expectedVersion: 1 })).body.code).toBe('stale_version');
    const items = (await call('dispatcher', 'GET', `/tasks/${task.id}/history`)).body.items;
    expect(items.at(-1)).toMatchObject({
      action: 'edit', fromStatus: null, toStatus: null,
      changes: [{ field: 'address', from: 'ул. Опечатка, 3, кв. 5', to: 'ул. Верная, 3, кв. 6' }, { field: 'description', from: null, to: null }],
    });
    const journal = await t.admin.query(`select details from audit.journal where object_id = $1 and action = 'tasks.edit'`, [task.id]);
    expect(JSON.stringify(journal.rows)).not.toContain('Течёт');
  });

  it('без изменений версия та же; закрытую нельзя; работник и чужой начальник не правят', async () => {
    const task = await create({ text: 'ул. Тихая, 1' });
    expect((await patch('dispatcher', task.id, { description: 'Капает' })).body.version).toBe(1);
    expect((await patch('worker', task.id, { description: 'x' })).status).toBe(403);
    expect((await patch('dispatcher', task.id, {})).status).toBe(400);
    await call('dispatcher', 'POST', `/tasks/${task.id}/cancel`, { reason: 'Дубль' });
    expect((await patch('dispatcher', task.id, { description: 'x' })).body.code).toBe('task_closed');
  });

  it('смена дома: служба меняется, только если её выбрало ядро и задачу никто не трогал', async () => {
    const h1 = await house('1', ids.z1!, ids.agent!);
    const h2 = await house('2', ids.z2!, ids.agent!);
    const auto = await create(h1);
    expect(auto.serviceId).toBe(ids.z1);
    const moved = (await patch('dispatcher', auto.id, { address: { text: h2.text } })).body;
    expect([moved.serviceId, moved.address.houseId]).toEqual([ids.z2, h2.houseId]);
    expect((await call('dispatcher', 'GET', `/tasks/${auto.id}/history`)).body.items.at(-1).serviceName).toBe('ЖЭУ 2');
    const assigned = await create(h1);
    await call('chief', 'POST', `/tasks/${assigned.id}/assign`, { assigneeId: ids.w });
    expect((await patch('chief', assigned.id, { address: h2 })).body.serviceId).toBe(ids.z1);
    const manual = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: h1, serviceId: ids.z1 })).body;
    await call('dispatcher', 'POST', `/tasks/${manual.id}/transfer`, { serviceId: ids.z2, reason: 'Их дом' });
    expect((await patch('dispatcher', manual.id, { address: { text: 'ул. Нигде, 0' } })).body.serviceId).toBe(ids.z2);
  });
});

describe.skipIf(!url)('блокировка входа', () => {
  it('lockedUntil виден, снятие обнуляет счёт и пишется в журнал', async () => {
    await t.admin.query(`update auth.credentials set locked_until = now() + interval '15 minutes' where person_id = $1`, [ids.w]);
    expect((await call('admin', 'GET', `/people/${ids.w}`)).body.lockedUntil).toEqual(expect.any(String));
    expect((await call('worker', 'DELETE', `/people/${ids.w}/lock`)).status).toBe(403);
    expect((await call('admin', 'DELETE', `/people/${ids.w}/lock`)).status).toBe(204);
    expect((await call('admin', 'GET', `/people/${ids.w}`)).body.lockedUntil).toBeNull();
    const j = await t.admin.query(`select 1 from audit.journal where object_id = $1 and action = 'people.unlock'`, [ids.w]);
    expect(j.rowCount).toBe(1);
  });
});

/** Сообщение жителю, которое бот так и не отправил. */
async function failed(text: string, taskId: string | null) {
  const { rows } = await t.admin.query(
    `insert into channel.outbox (org_id, channel, chat_id, text, task_id, attempts, failed_at, error)
     values ($1, 'max', $2, $3, $4, 5, now(), 'chat not found') returning id`,
    [ids.org, `chat-${RUN}`, text, taskId],
  );
  return rows[0].id as string;
}

describe.skipIf(!url)('неотправленные жителям', () => {
  it('кто что видит: диспетчер всё, начальник — свои службы, работник — 403; без телефона и чата', async () => {
    const own = await create({ text: 'ул. Своя, 1' });
    const m1 = await failed('По заявке: взяли в работу', own.id);
    const m2 = await failed('Без заявки', null);
    const list = async (who: string) => (await call(who, 'GET', '/resident-messages/failed?limit=200')).body.items.map((x: { id: string }) => x.id);
    expect(await list('dispatcher')).toEqual(expect.arrayContaining([m1, m2]));
    expect(await list('chief')).toContain(m1);
    expect(await list('chief')).not.toContain(m2);
    expect(await list('chief2')).not.toContain(m1);
    expect((await call('worker', 'GET', '/resident-messages/failed')).status).toBe(403);
    const item = (await call('chief', 'GET', '/resident-messages/failed')).body.items.find((x: { id: string }) => x.id === m1);
    expect(item).toMatchObject({ taskId: own.id, taskNumber: own.number, attempts: 5, error: 'chat not found' });
    expect(Object.keys(item)).not.toContain('chatId');
  });

  it('повтор: копия в конец очереди, исходное уходит из списка, второй раз — 409, чужой — 404', async () => {
    const task = await create({ text: 'ул. Повторная, 2' });
    const id = await failed('Повторить меня', task.id);
    expect((await call('chief2', 'POST', `/resident-messages/failed/${id}/retry`)).status).toBe(404);
    expect((await call('dispatcher', 'POST', `/resident-messages/failed/${id}/retry`)).status).toBe(204);
    expect((await call('dispatcher', 'POST', `/resident-messages/failed/${id}/retry`)).body.code).toBe('already_retried');
    const { rows } = await t.admin.query(
      `select failed_at is null as pending, task_id from channel.outbox where task_id = $1 order by created_at`, [task.id]);
    expect(rows.map((r) => r.pending)).toEqual([false, true]);
    expect(rows[1].task_id).toBe(task.id);
    const left = (await call('dispatcher', 'GET', '/resident-messages/failed?limit=200')).body.items;
    expect(left.map((x: { id: string }) => x.id)).not.toContain(id);
  });
});
