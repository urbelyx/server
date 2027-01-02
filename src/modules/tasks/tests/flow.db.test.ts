import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест ход задачи');
  const svc = async (title: string) => (await call('admin', 'POST', '/services', { title, deliveryMode: 'manual' })).body.id as string;
  ids.zheu = await svc('ЖЭУ 1');
  ids.avar = await svc('Аварийная');
  ids.w = await person('worker', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  ids.w2 = await person('worker2', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  await person('outsider', ['worker'], [{ serviceId: ids.avar, position: 'worker' }]);
  await person('chief', ['chief'], [{ serviceId: ids.zheu, position: 'chief' }]);
  await person('dispatcher', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'pipe', title: 'Течь', dueMinutes: 120, serviceId: ids.zheu })).body.id;
  ids.wt2 = (await call('admin', 'POST', '/work-types', { code: 'power', title: 'Нет света', dueMinutes: 60, serviceId: ids.avar })).body.id;
});
afterAll(async () => t?.close());

const create = async (text: string, phone = '+70000001234') =>
  (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text }, applicantPhone: phone })).body;

describe.skipIf(!url)('номер, версия, поиск, счётчики', () => {
  it('короткий номер по порядку, имена служб и вида работ в задаче', async () => {
    const a = await create('ул. Первая, 1');
    const b = await create('ул. Вторая, 2');
    expect(b.number).toBe(a.number + 1);
    expect(a).toMatchObject({ version: 1, serviceName: 'ЖЭУ 1', workTypeTitle: 'Течь', assigneeName: null });
  });

  it('поиск по номеру, адресу и цифрам телефона; total', async () => {
    const c = await create('ул. Редкая, 7', '+7 000 555-66-77');
    const q = async (s: string) => (await call('dispatcher', 'GET', `/tasks?q=${encodeURIComponent(s)}`)).body;
    expect((await q(`№${c.number}`)).items.map((x: { id: string }) => x.id)).toEqual([c.id]);
    expect((await q('Редкая')).items[0].id).toBe(c.id);
    expect((await q('556677')).items.map((x: { id: string }) => x.id)).toEqual([c.id]);
    expect((await q('8 000 555-66-77')).items.map((x: { id: string }) => x.id)).toEqual([c.id]);
    const flat = (await call('dispatcher', 'POST', '/tasks', {
      workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Длинная, 12', premise: 'кв. 54' } })).body;
    expect((await q('длинная 54')).items.map((x: { id: string }) => x.id)).toEqual([flat.id]);
    expect((await q('54 длинная')).items.map((x: { id: string }) => x.id)).toEqual([flat.id]);
    expect((await call('dispatcher', 'GET', `/tasks?q=${encodeURIComponent('. ;')}`)).body).toMatchObject({ items: [], total: 0 });
    const all = (await call('dispatcher', 'GET', '/tasks?limit=1')).body;
    expect(all.total).toBeGreaterThanOrEqual(3);
    expect(all.items).toHaveLength(1);
  });

  it('несколько статусов, отбор по службе, «тихие» скрыты по умолчанию', async () => {
    const d = await create('ул. Тихая, 3');
    await t.admin.query(`update core.tasks set quiet = true where id = $1`, [d.id]);
    const ids2 = async (qs: string) => (await call('dispatcher', 'GET', `/tasks?limit=200&${qs}`)).body.items.map((x: { id: string }) => x.id);
    expect(await ids2('status=new&status=assigned')).not.toContain(d.id);
    expect(await ids2('quiet=true')).toEqual([d.id]);
    expect((await ids2(`serviceId=${ids.avar}`))).toEqual([]);
  });

  it('счётчики вкладок', async () => {
    const up = await create('ул. Поднятая, 5');
    await t.admin.query(`update core.tasks set escalation_level = 1 where id = $1`, [up.id]);
    const c = (await call('dispatcher', 'GET', '/tasks/counts')).body;
    expect(c.unassigned).toBeGreaterThanOrEqual(3);
    expect(c).toMatchObject({ mine: 0, awaitingConfirm: 0 });
    const total = async (qs: string) => (await call('dispatcher', 'GET', `/tasks?limit=1&${qs}`)).body.total;
    expect(c.new).toBe(await total('status=new'));
    expect(c.new).toBeGreaterThanOrEqual(c.unassigned);
    expect([c.escalated, c.escalated >= 1]).toEqual([await total('escalated=true'), true]);
  });

  it('чужая правка: старая версия — 409 stale_version, ничего не меняется', async () => {
    const task = await create('ул. Спорная, 4');
    expect((await call('chief', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w, expectedVersion: 1 })).body.version).toBe(2);
    const late = await call('dispatcher', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w2, expectedVersion: 1 });
    expect(late).toMatchObject({ status: 409, body: { code: 'stale_version' } });
    expect((await call('dispatcher', 'GET', `/tasks/${task.id}`)).body).toMatchObject({ assigneeId: ids.w, assigneeName: 'Тест worker' });
  });
});

describe.skipIf(!url)('взять себе, возврат, закрыть без выезда', () => {
  it('работник видит очередь своей службы кратко и берёт задачу; второй — 409', async () => {
    const task = await create('ул. Очередь, 5');
    const queue = (await call('worker', 'GET', '/me/offers')).body.open.map((x: { taskId: string }) => x.taskId);
    expect(queue).toContain(task.id);
    expect((await call('worker', 'GET', '/tasks?available=true&limit=200')).body.items).toEqual([]);
    expect((await call('outsider', 'POST', `/tasks/${task.id}/take`)).status).toBe(404);
    expect((await call('worker', 'POST', `/tasks/${task.id}/take`)).body).toMatchObject({ status: 'assigned', assigneeId: ids.w });
    expect((await call('worker2', 'POST', `/tasks/${task.id}/take`)).body.code).toBe('already_taken');
  });

  it('вернуть на доработку: из «выполнена» тому же исполнителю с причиной', async () => {
    const task = await create('ул. Доработка, 6');
    await call('worker', 'POST', `/tasks/${task.id}/take`);
    await call('worker', 'POST', `/tasks/${task.id}/complete`, { note: 'Сделал' });
    expect((await call('worker', 'POST', `/tasks/${task.id}/return`, { reason: 'Нет' })).status).toBe(403);
    const back = await call('chief', 'POST', `/tasks/${task.id}/return`, { reason: 'Течь осталась' });
    expect(back.body).toMatchObject({ status: 'assigned', assigneeId: ids.w, returnReason: 'Течь осталась' });
    expect((await call('worker', 'POST', `/tasks/${task.id}/start`)).body.status).toBe('in_progress');
  });

  it('передали другой службе после возврата: там заявка не возвращённая, причина остаётся в ходе работы', async () => {
    const task = await create('ул. Возвратная, 7');
    await call('worker', 'POST', `/tasks/${task.id}/take`);
    await call('worker', 'POST', `/tasks/${task.id}/complete`, { note: 'Перекрыли' });
    await call('chief', 'POST', `/tasks/${task.id}/return`, { reason: 'Нужен ремонт' });
    const moved = await call('dispatcher', 'POST', `/tasks/${task.id}/transfer`, { serviceId: ids.avar, reason: 'Ремонт за вами' });
    expect(moved.body).toMatchObject({ serviceId: ids.avar, returnReason: null, transferReason: 'Ремонт за вами' });
    const notes = (await call('dispatcher', 'GET', `/tasks/${task.id}/notes`)).body.items;
    expect(notes).toContainEqual(expect.objectContaining({ kind: 'return', text: 'Нужен ремонт' }));
  });

  it('закрыть без выезда может диспетчер, работник — нет; из «в работе» — нельзя', async () => {
    const task = await create('ул. Звонок, 8');
    expect((await call('worker', 'POST', `/tasks/${task.id}/resolve`, { kind: 'consultation', note: 'x' })).status).toBe(403);
    const done = await call('dispatcher', 'POST', `/tasks/${task.id}/resolve`, { kind: 'solved_by_phone', note: 'Перекрыли кран' });
    expect(done.body).toMatchObject({ status: 'closed', resolution: 'solved_by_phone', resultNote: 'Перекрыли кран' });
    const busy = await create('ул. Занятая, 9');
    await call('worker', 'POST', `/tasks/${busy.id}/take`);
    await call('worker', 'POST', `/tasks/${busy.id}/start`);
    expect((await call('dispatcher', 'POST', `/tasks/${busy.id}/resolve`, { kind: 'consultation', note: 'x' })).body.code).toBe('bad_status');
  });

});

describe.skipIf(!url)('решения о приёмке и взятии', () => {
  it('работу вернули на доработку: «без выезда» диспетчеру отказ, начальник закрывает (решение 15)', async () => {
    const task = await create('ул. Обходная, 6');
    await call('worker', 'POST', `/tasks/${task.id}/take`);
    await call('worker', 'POST', `/tasks/${task.id}/complete`, { note: 'Сделал' });
    await call('chief', 'POST', `/tasks/${task.id}/return`, { reason: 'Течь осталась' });
    const phone = { kind: 'solved_by_phone', note: 'Житель доволен' };
    expect(await call('dispatcher', 'POST', `/tasks/${task.id}/resolve`, phone)).toMatchObject({ status: 403, body: { code: 'needs_acceptance' } });
    expect((await call('chief', 'POST', `/tasks/${task.id}/resolve`, phone)).body).toMatchObject({ status: 'closed', resolution: 'solved_by_phone' });
  });

  it('отсутствующий и «не на связи» заявку сам не берёт и в свободных не видит; пустой график не мешает (решение 38)', async () => {
    const task = await create('ул. Больничная, 1');
    const open = async () => (await call('worker2', 'GET', '/me/offers')).body.open.map((x: { taskId: string }) => x.taskId);
    const take = () => call('worker2', 'POST', `/tasks/${task.id}/take`);
    expect(await open()).toContain(task.id);
    const at = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    const sick = (await call('admin', 'POST', '/absences', { personId: ids.w2, kind: 'sick', startsAt: at(-1), endsAt: at(24) })).body.id;
    expect(await open()).not.toContain(task.id);
    expect(await take()).toMatchObject({ status: 409, body: { code: 'unavailable' } });
    await call('admin', 'DELETE', `/absences/${sick}`);
    await call('admin', 'PUT', `/people/${ids.w2}/availability`, { availability: 'offline' });
    expect(await take()).toMatchObject({ status: 409, body: { code: 'unavailable' } });
    await call('admin', 'PUT', `/people/${ids.w2}/availability`, { availability: 'available' });
    expect((await take()).body).toMatchObject({ status: 'assigned', assigneeId: ids.w2 });
  });
});

describe.skipIf(!url)('передача, история, ключ операции', () => {
  it('передача в Аварийную снимает исполнителя; история показывает ход', async () => {
    const task = await create('ул. Авария, 10');
    await call('worker', 'POST', `/tasks/${task.id}/take`);
    const moved = await call('dispatcher', 'POST', `/tasks/${task.id}/transfer`, { serviceId: ids.avar, reason: 'Передано устно', workTypeId: ids.wt2 });
    expect(moved.body).toMatchObject({ status: 'new', assigneeId: null, serviceId: ids.avar, transferReason: 'Передано устно', workTypeTitle: 'Нет света' });
    expect((await call('chief', 'POST', `/tasks/${task.id}/transfer`, { serviceId: ids.zheu, reason: 'Назад' })).status).toBe(404);
    const h = (await call('dispatcher', 'GET', `/tasks/${task.id}/history`)).body.items;
    expect(h.map((x: { action: string }) => x.action)).toEqual(['created', 'take', 'transfer']);
    expect(h[1]).toMatchObject({ actorName: 'Тест worker', fromStatus: 'new', toStatus: 'assigned', assigneeName: 'Тест worker' });
    expect(h[2]).toMatchObject({ serviceName: 'Аварийная', toStatus: 'new' });
  });

  it('/me отдаёт свои службы', async () => {
    const me = (await call('worker', 'GET', '/me')).body;
    expect(me.memberships).toEqual([{ serviceId: ids.zheu, serviceName: 'ЖЭУ 1', position: 'worker' }]);
  });
});

describe.skipIf(!url)('нагрузка, свежесть подключений, дома', () => {
  it('нагрузка: исполнители службы с числом открытых задач, без права — 403', async () => {
    const w = (await call('dispatcher', 'GET', `/tasks/workload?serviceId=${ids.zheu}`)).body.items;
    const names = w.map((x: { name: string }) => x.name);
    expect(names.sort()).toEqual(['Тест worker', 'Тест worker2']); // начальник заявки не выполняет
    expect(w.find((x: { name: string }) => x.name === 'Тест worker').open).toBeGreaterThanOrEqual(1);
    expect((await call('worker', 'GET', `/tasks/workload?serviceId=${ids.zheu}`)).status).toBe(403);
    expect((await call('chief', 'GET', `/tasks/workload?serviceId=${ids.avar}`)).status).toBe(403);
  });

  it('свежесть подключений видна любому сотруднику; дома ищет и администратор', async () => {
    const s = await call('worker', 'GET', '/integration/status');
    expect(s).toMatchObject({ status: 200, body: { items: [] } });
    expect((await call('admin', 'GET', '/houses?q=x')).status).toBe(200);
  });
});
