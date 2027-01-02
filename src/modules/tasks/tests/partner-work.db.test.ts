// Наш дом, работу делает подрядчик: заявка не закрывается, сделанное проверяет наш сотрудник (решение владельца 25.12.2026). Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let orgId: string;
const id: Record<string, string> = {};
const call = (n: string, m: string, p: string, b?: unknown) => t.api.call(n, m, p, b);
const day = (shift: number) => new Date(Date.now() + shift * 86_400_000).toISOString().slice(0, 10);
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];

async function person(name: string, roles: string[], memberships: object[] = []) {
  id[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', id[name]!, name);
}

async function seed() {
  await call('admin', 'PATCH', '/settings', { emergencyThreshold: 100 });
  id.z1 = (await call('admin', 'POST', '/services', { title: 'ЖЭУ-1', deliveryMode: 'via_master', isDefault: true })).body.id;
  id.lift = (await call('admin', 'POST', '/work-types', { code: 'lift', title: 'Лифт', dueMinutes: 60 })).body.id;
  id.roof = (await call('admin', 'POST', '/work-types', { code: 'roof', title: 'Кровля', dueMinutes: 60 })).body.id;
  const { rows } = await t.admin.query(`insert into core.houses (org_id, address) values ($1, '{"text": "Выдуманная ул, д.1"}') returning id`, [orgId]);
  id.house = rows[0].id;
  await person('disp', ['dispatcher']);
  await person('chief', ['chief'], [{ serviceId: id.z1, position: 'chief' }]);
  await person('worker', ['worker'], [{ serviceId: id.z1, position: 'worker' }]);
  for (const title of ['Лифтовая', 'Другая лифтовая']) {
    const p = (await call('admin', 'POST', '/partners', { title, kinds: ['contractor'] })).body.id;
    id[title] = p;
    await call('admin', 'POST', '/agreements', { partnerId: p, performer: 'partner', houses: 'own', workTypeIds: [id.lift], referralAllowed: true, basis: 'Выдуманный договор', validFrom: day(-3) });
  }
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест подрядчика');
  await seed();
});
afterAll(async () => t?.close());

const create = async (workTypeId = id.lift) =>
  (await call('disp', 'POST', '/tasks', { workTypeId, title: 'Проверка', address: { houseId: id.house, text: 'Выдуманная' } })).body;
const pass = (taskId: string, b: object = {}, who = 'disp') =>
  call(who, 'POST', `/tasks/${taskId}/referral`, { kind: 'passed', partnerId: id['Лифтовая'], acceptedBy: 'Выдуманный Приёмщик', ...b });
const end = (taskId: string, b: object, who = 'disp') => call(who, 'POST', `/tasks/${taskId}/partner-work/end`, b);
const get = async (taskId: string) => (await call('disp', 'GET', `/tasks/${taskId}`)).body;
const outcomes = async (taskId: string) => (await t.admin.query(`select outcome from core.partner_works where task_id = $1 order by created_at`, [taskId])).rows.map((r) => r.outcome);

describe.skipIf(!url)('работа подрядчика на нашем доме', () => {
  it('заявка открыта у службы, видно, кто работает; нашу проверку и приёмку никто не обошёл', async () => {
    const task = await create();
    const r = await pass(task.id, { note: 'Обещали завтра' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'new', serviceId: id.z1, resolution: null, referral: null, closedAt: null, dueAt: task.dueAt,
      partnerWork: { partnerTitle: 'Лифтовая', acceptedBy: 'Выдуманный Приёмщик', note: 'Обещали завтра', byName: 'Тест disp' } });
    expect(r.body.version).toBeGreaterThan(task.version);
    await call('chief', 'POST', `/tasks/${task.id}/assign`, { assigneeId: id.worker });
    expect((await get(task.id)).partnerWork).not.toBeNull();
    expect((await end(task.id, { outcome: 'finished' })).body).toMatchObject({ status: 'assigned', partnerWork: null });
    expect((await call('worker', 'POST', `/tasks/${task.id}/complete`, { note: 'Проверил' })).body.status).toBe('done');
    expect((await call('chief', 'POST', `/tasks/${task.id}/confirm`, {})).body.status).toBe('closed');
    expect(await outcomes(task.id)).toEqual(['finished']);
  });

  it('отказалась или молчит — заявка у той же службы, можно отдать другой; в истории видно обеих', async () => {
    const task = await create();
    await pass(task.id);
    expect(code(await pass(task.id, { partnerId: id['Другая лифтовая'] }))).toEqual([409, 'partner_works']);
    expect((await end(task.id, { outcome: 'refused', note: 'Нет людей' })).body).toMatchObject({ status: 'new', serviceId: id.z1, partnerWork: null });
    expect(code(await end(task.id, { outcome: 'silent' }))).toEqual([409, 'no_partner_work']);
    expect((await pass(task.id, { partnerId: id['Другая лифтовая'] })).body.partnerWork.partnerTitle).toBe('Другая лифтовая');
    const items = (await call('disp', 'GET', `/tasks/${task.id}/history`)).body.items as { action: string; reason: string | null; toStatus: string | null }[];
    expect(items.filter((x) => x.action.startsWith('partner_work')).map((x) => [x.action, x.reason, x.toStatus]).sort())
      .toEqual([['partner_work', 'Другая лифтовая', null], ['partner_work', 'Лифтовая', null], ['partner_work_ended', 'refused', null]]);
    expect((await call('disp', 'GET', `/tasks/${task.id}/notes`)).body.items.map((n: { text: string }) => n.text)).toEqual(['Нет людей']);
    const { rows } = await t.admin.query(`select string_agg(details::text, '') d from audit.journal where object_id = $1`, [task.id]);
    expect(rows[0].d).not.toMatch(/Приёмщик|Нет людей/);
  });

  it('заявку сдали или отменили — работа организации кончилась вместе с ней; начатую отдать можно, закрытую нет', async () => {
    const done = await create();
    await call('chief', 'POST', `/tasks/${done.id}/assign`, { assigneeId: id.worker });
    await call('worker', 'POST', `/tasks/${done.id}/start`, {});
    expect((await pass(done.id)).body).toMatchObject({ status: 'in_progress', assigneeId: id.worker });
    expect((await call('worker', 'POST', `/tasks/${done.id}/complete`, { note: 'Готово' })).body.partnerWork).toBeNull();
    expect(await outcomes(done.id)).toEqual(['closed']);
    expect(code(await pass(done.id))).toEqual([409, 'bad_status']);
    const gone = await create();
    await pass(gone.id);
    expect((await call('disp', 'POST', `/tasks/${gone.id}/cancel`, { reason: 'Ошибка' })).body).toMatchObject({ status: 'cancelled', partnerWork: null });
  });
});

describe.skipIf(!url)('работа подрядчика: отказы и гонки', () => {
  it('без договорённости, без приёмщика, работником и по аварии — отказ', async () => {
    expect(code(await pass((await create(id.roof)).id))).toEqual([409, 'no_agreement']);
    const task = await create();
    expect((await pass(task.id, { acceptedBy: undefined })).status).toBe(400);
    await call('chief', 'POST', `/tasks/${task.id}/assign`, { assigneeId: id.worker });
    expect((await pass(task.id, {}, 'worker')).status).toBe(403);
    await pass(task.id, {}, 'chief');
    expect((await end(task.id, { outcome: 'finished' }, 'worker')).status).toBe(403);
    const danger = await create();
    await t.admin.query(`update core.tasks set emergency_group = gen_random_uuid() where id = $1`, [danger.id]);
    expect(code(await pass(danger.id))).toEqual([409, 'emergency_task']);
  });

  it('двое отдают одновременно — работает одна; об опасности в заметке людей зовут', async () => {
    const task = await create();
    const both = await Promise.all([pass(task.id), pass(task.id, { partnerId: id['Другая лифтовая'] }, 'chief')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    const gas = await create();
    await pass(gas.id);
    expect((await end(gas.id, { outcome: 'silent', note: 'В подъезде сильный запах газа' })).body).toMatchObject({ partnerWork: null, hazard: 'gas' });
  });
});

describe.skipIf(!url)('работа подрядчика и приёмка', () => {
  it('«без выезда» приёмку не обходит: пока организация работает и после «закончила» диспетчеру отказ, начальник может (решения 15 и 96)', async () => {
    const task = await create();
    const phone = { kind: 'solved_by_phone', note: 'Сказали, что всё сделали' };
    await pass(task.id);
    expect(code(await call('disp', 'POST', `/tasks/${task.id}/resolve`, phone))).toEqual([403, 'needs_acceptance']);
    await end(task.id, { outcome: 'finished' });
    expect(code(await call('disp', 'POST', `/tasks/${task.id}/resolve`, phone))).toEqual([403, 'needs_acceptance']);
    expect(await get(task.id)).toMatchObject({ status: 'new', resolution: null });
    expect((await call('chief', 'POST', `/tasks/${task.id}/resolve`, phone)).body).toMatchObject({ status: 'closed', resolution: 'solved_by_phone' });
    const silent = await create();
    await pass(silent.id);
    await end(silent.id, { outcome: 'silent' });
    expect((await call('disp', 'POST', `/tasks/${silent.id}/resolve`, phone)).body.status).toBe('closed');
  });
});
