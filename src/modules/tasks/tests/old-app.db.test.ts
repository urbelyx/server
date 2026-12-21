// Что просят экраны старого приложения (договор 0.25.0): логин и функции в /me, телефон службы, нагрузка
// с просрочкой и «на проверке», фото у своего отчёта и размеры, номера при передаче задач.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

process.env.PHOTOS_DIR = mkdtempSync(join(tmpdir(), 'photos-'));
let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}
async function upload(who: string, taskId: string, bytes: Buffer) {
  await call(who, 'GET', '/me');
  const token = (t.api as unknown as { tokens: Map<string, string> }).tokens.get(who)!;
  const res = await t.api.app.inject({ method: 'POST', url: `/tasks/${taskId}/photos`, payload: bytes, headers: { authorization: `Bearer ${token}`, 'content-type': 'image/jpeg' } });
  return res.json();
}
const picture = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080' } }).jpeg().toBuffer();

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  const orgId = await seedOrg(t, 'Тест старого приложения');
  ids.org = orgId;
  ids.svc = (await call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'manual', phone: '8 (34775) 0-00-00' })).body.id;
  ids.w = await person('ow', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  ids.w2 = await person('ow2', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  await person('oc', ['chief'], [{ serviceId: ids.svc, position: 'chief' }]);
  await person('od', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'oa', title: 'Течь', dueMinutes: 120, serviceId: ids.svc })).body.id;
});
afterAll(async () => t?.close());

const newTask = async () => (await call('od', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Первая, 1' } })).body;

describe.skipIf(!url)('экраны старого приложения', () => {
  it('/me: логин и включённые функции', async () => {
    const me = (await call('ow', 'GET', '/me')).body;
    expect(me.login).toMatch(/ow/);
    expect(me.features).toEqual({ messengerLogin: false, aiSuggestions: false, residentReplies: false,
      residentAccounts: false, meterReminders: false, readingsExport: false });
    await call('admin', 'PATCH', '/settings', { residentReplies: true });
    expect((await call('od', 'GET', '/me')).body.features.residentReplies).toBe(true);
  });

  it('телефон службы в службе и в задаче; убрать пустой строкой', async () => {
    const task = await newTask();
    expect(task.servicePhone).toBe('8 (34775) 0-00-00');
    expect((await call('admin', 'PATCH', `/services/${ids.svc}`, { phone: '' })).body.phone).toBeNull();
    await call('admin', 'PATCH', `/services/${ids.svc}`, { phone: '0-00-01' });
    expect((await call('od', 'GET', `/tasks/${task.id}`)).body.servicePhone).toBe('0-00-01');
  });

  it('фото с размерами относятся к своему отчёту о выполнении', async () => {
    const task = await newTask();
    await call('oc', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w });
    await call('ow', 'POST', `/tasks/${task.id}/start`, {});
    const first = await upload('ow', task.id, await picture(40, 30));
    expect(first).toMatchObject({ width: 40, height: 30, noteId: null });
    await call('ow', 'POST', `/tasks/${task.id}/complete`, { note: 'Заменил вентиль' });
    await call('oc', 'POST', `/tasks/${task.id}/return`, { reason: 'Течёт снова' });
    await call('ow', 'POST', `/tasks/${task.id}/start`, {});
    await upload('ow', task.id, await picture(20, 50));
    await call('ow', 'POST', `/tasks/${task.id}/complete`, { note: 'Подтянул' });
    const notes = (await call('oc', 'GET', `/tasks/${task.id}/notes`)).body.items.filter((n: { kind: string }) => n.kind === 'complete');
    const photos = (await call('oc', 'GET', `/tasks/${task.id}/photos`)).body.items;
    expect(photos.map((p: { noteId: string }) => p.noteId)).toEqual(notes.map((n: { id: string }) => n.id));
    ids.done = task.id;
  });

  it('нагрузка: просрочено, на проверке, до когда отсутствует; передача — с номерами', async () => {
    const late = await newTask();
    await call('oc', 'POST', `/tasks/${late.id}/assign`, { assigneeId: ids.w });
    await t.admin.query(`update core.tasks set due_at = now() - interval '1 hour' where id = $1`, [late.id]);
    const until = new Date(Date.now() + 3 * 86400_000).toISOString();
    await call('oc', 'POST', '/absences', { personId: ids.w2, kind: 'vacation', startsAt: new Date(Date.now() - 3600_000).toISOString(), endsAt: until });
    const items = (await call('oc', 'GET', `/tasks/workload?serviceId=${ids.svc}`)).body.items;
    const w = items.find((i: { personId: string }) => i.personId === ids.w);
    expect(w).toMatchObject({ overdue: 1, review: 1, absentUntil: null });
    expect(items.find((i: { personId: string }) => i.personId === ids.w2).absentUntil).toBe(until);
    const moved = (await call('oc', 'POST', `/people/${ids.w}/tasks/reassign`, { targetId: ids.w2 })).body;
    for (const m of [...moved.moved, ...moved.skipped]) expect(typeof m.number).toBe('number');
  });
});

describe.skipIf(!url)('замечания панели', () => {
  it('ручная заявка по дому участка уходит в службу дома; вид работ без службы', async () => {
    const agent = (await issueAgentKey(t.appPool, ids.org!, 'агент')).token;
    const house = { externalId: 'oh1', address: { text: 'ул. Домовая, 1' }, active: true };
    await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: [house] }, agent);
    const { rows } = await t.admin.query(`select house_id from core.house_links where org_id = $1 and external_id = 'oh1'`, [ids.org]);
    await call('admin', 'PUT', '/houses/services', { items: [{ houseId: rows[0].house_id, serviceId: ids.svc }] });
    const wt = (await call('admin', 'POST', '/work-types', { code: 'byhouse', title: 'По дому', dueMinutes: 60 })).body.id;
    const task = (await call('od', 'POST', '/tasks', { workTypeId: wt, title: 'Течь', address: { text: 'ул. Домовая, 1', houseId: rows[0].house_id } })).body;
    expect(task.serviceId).toBe(ids.svc);
    // Служба вида работ без галочки уступает участку дома, с галочкой «важнее участка» — нет.
    const emergency = (await call('admin', 'POST', '/services', { title: 'Аварийная', deliveryMode: 'manual' })).body.id;
    const leak = (await call('admin', 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 60, serviceId: emergency })).body;
    const gas = (await call('admin', 'POST', '/work-types', { code: 'gas', title: 'Запах газа', dueMinutes: 60, serviceId: emergency, overHouse: true })).body;
    expect([leak.overHouse, gas.overHouse]).toEqual([false, true]);
    const address = { text: 'ул. Домовая, 1', houseId: rows[0].house_id };
    expect((await call('od', 'POST', '/tasks', { workTypeId: leak.id, title: 'Течь', address })).body.serviceId).toBe(ids.svc);
    expect((await call('od', 'POST', '/tasks', { workTypeId: gas.id, title: 'Газ', address })).body.serviceId).toBe(emergency);
  });

  it('начальник участка пишет ход работы; MAX без чата — «свяжите заново»', async () => {
    const task = await newTask();
    await call('oc', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w });
    expect((await call('oc', 'POST', `/tasks/${task.id}/notes`, { text: 'Созвонился, будет к 15:00' })).status).toBe(201);
    expect((await call('od', 'POST', `/tasks/${task.id}/notes`, { text: 'нельзя' })).status).toBe(403);
    await t.admin.query(`insert into core.staff_messengers (org_id, person_id, channel, sender_id) values ($1, $2, 'max', 'old-sender')`, [ids.org, ids.w2]);
    expect((await call('oc', 'POST', `/people/${ids.w2}/messenger/max/test`)).body.code).toBe('messenger_relink_required');
  });
});

describe.skipIf(!url)('задачу передали другому', () => {
  it('прежнему исполнителю — 404 task_transferred с понятным текстом; чужому — обычное «не найдено»', async () => {
    const task = await newTask();
    await call('oc', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w });
    expect((await call('ow', 'GET', `/tasks/${task.id}`)).status).toBe(200);
    await call('oc', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w2 });
    const res = await call('ow', 'GET', `/tasks/${task.id}`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('task_transferred');
    expect(res.body.message).toBe(`Заявку № ${task.number} передали: Тест ow2 (решил Тест oc)`);
    expect((await call('ow', 'POST', `/tasks/${task.id}/start`, {})).body.code).toBe('task_transferred');
    const other = await newTask();
    await call('oc', 'POST', `/tasks/${other.id}/assign`, { assigneeId: ids.w2 });
    expect((await call('ow', 'GET', `/tasks/${other.id}`)).body.code).toBe('not_found');
  });
});
