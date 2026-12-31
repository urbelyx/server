import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

// Отключение и подключение электроэнергии должникам (договор 0.22.0): кандидаты, задача, результат, «внесено».
let t: TestDb;
let token: string;
const ids: Record<string, string> = {};
const meta = { connector: 'accounting', readAt: '2026-12-10T08:00:00Z' };
const push = (path: string, body: object) => t.api.raw('POST', path, { ...meta, ...body }, token);
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const daysAgo = (n: number) => new Date(Date.now() + 5 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);

async function person(name: string, roles: string[], memberships: object[] = []) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  const orgId = await seedOrg(t, 'Тест электроэнергии');
  token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.zheu = (await call('admin', 'POST', '/services', { title: 'ЖЭУ-1', deliveryMode: 'via_master' })).body.id;
  await person('dir', ['director']);
  await person('disp', ['dispatcher']);
  await person('chief', ['chief'], [{ serviceId: ids.zheu, position: 'chief' }]);
  ids.w = await person('el', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  await push('/integration/houses', { items: [{ externalId: 'h1', address: { text: 'ул. Выдуманная, 1' }, active: true }] });
  const acc = (id: string) => ({ externalId: id, number: `ЛС-${id}`, houseExternalId: 'h1', premise: id.slice(1), active: true });
  await push('/integration/accounts', { items: [acc('a1'), acc('a2'), acc('a3')] });
  const { rows } = await t.admin.query(`select house_id from core.house_links where org_id = $1`, [orgId]);
  await call('admin', 'PUT', '/houses/services', { items: [{ houseId: rows[0].house_id, serviceId: ids.zheu }] });
  await push('/integration/debt-snapshots', { cursor: 's1', fullEnd: true, period: '2026-12', complete: true, items: [
    { accountExternalId: 'a1', amount: '5400.00', overdueMonths: 4 },
    { accountExternalId: 'a2', amount: '300.00', overdueMonths: 0, powerOffSince: '2026-10-01' },
    { accountExternalId: 'a3', amount: '9000.00', overdueMonths: 7, powerOffSince: '2026-09-15' },
  ] });
});
afterAll(async () => t?.close());

describe.skipIf(!url)('кандидаты', () => {
  it('к отключению — долг от 3 мес. и свет есть; к подключению — свет отключён, долга нет', async () => {
    const cut = (await call('dir', 'GET', '/power/candidates?kind=cutoff')).body;
    expect(cut.items.map((x: { premise: string }) => x.premise)).toEqual(['1']);
    expect(cut.items[0]).toMatchObject({ amount: 5400, months: 4, powerOffSince: null, serviceName: 'ЖЭУ-1', openTaskNumber: null });
    ids.a1 = cut.items[0].accountId;
    const res = (await call('dir', 'GET', '/power/candidates?kind=restore')).body;
    expect(res.items).toEqual([expect.objectContaining({ premise: '2', powerOffSince: '2026-10-01' })]);
    expect(JSON.stringify(cut)).not.toContain('ЛС-a1');
    expect((await call('disp', 'GET', '/power/candidates?kind=cutoff')).status).toBe(403);
    const premises = (await call('dir', 'GET', '/debts/premises?minMonths=0')).body.items;
    expect(premises.find((x: { premise: string }) => x.premise === '3').powerOffSince).toBe('2026-09-15');
  });
});

describe.skipIf(!url)('задача электромонтёру', () => {
  it('отключение только через 20 дней после уведомления; одна открытая задача на помещение', async () => {
    const job = (extra: object) => call('dir', 'POST', '/power/jobs', { kind: 'cutoff', accountId: ids.a1, ...extra });
    expect((await job({})).status).toBe(400);
    expect((await job({ noticeDeliveredOn: daysAgo(10), noticeMethod: 'hand' })).status).toBe(400);
    const r = await job({ noticeDeliveredOn: daysAgo(25), noticeMethod: 'registered_mail' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ title: 'Приостановление электроснабжения', serviceId: ids.zheu, address: { text: 'ул. Выдуманная, 1, кв. 1' } });
    expect(r.body.fieldWork).toMatchObject({ kind: 'cutoff', action: 'Отключить электроэнергию', debt: 5400, months: 4,
      requires: { meterReading: true, sealNumber: true }, result: null, enteredAt: null, noticeMethod: 'registered_mail' });
    expect(r.body.description).not.toContain('ЛС-a1');
    ids.task = r.body.id;
    expect((await job({ noticeDeliveredOn: daysAgo(25), noticeMethod: 'hand' })).status).toBe(409);
    expect((await call('dir', 'GET', '/power/candidates?kind=cutoff')).body.items[0].openTaskNumber).toBe(r.body.number);
  });

  it('выполнение требует показание и пломбу; потом «внесено в учётную систему»', async () => {
    await call('chief', 'POST', `/tasks/${ids.task}/assign`, { assigneeId: ids.w });
    const done = (fieldResult?: object) => call('el', 'POST', `/tasks/${ids.task}/complete`, { note: 'Отключил', fieldResult });
    expect((await done()).status).toBe(400);
    expect((await done({ outcome: 'done', meterReading: '12345' })).status).toBe(400);
    const ok = await done({ outcome: 'done', meterReading: '12345,6', sealNumber: 'П-77' });
    expect(ok.status).toBe(200);
    expect(ok.body.fieldWork.result).toMatchObject({ outcome: 'done', meterReading: '12345.6', sealNumber: 'П-77' });
    const reported = (await call('dir', 'GET', '/power/jobs?state=reported')).body;
    expect(reported.items.map((x: { taskId: string }) => x.taskId)).toEqual([ids.task]);
    const e = await call('dir', 'POST', `/power/jobs/${ids.task}/entered`);
    expect(e.status).toBe(200);
    expect(e.body.fieldWork.enteredAt).not.toBeNull();
    expect((await call('dir', 'POST', `/power/jobs/${ids.task}/entered`)).status).toBe(409);
    expect((await call('dir', 'GET', '/power/jobs?state=entered')).body.total).toBe(1);
  });
});

describe.skipIf(!url)('сумма долга', () => {
  it('видна директору; остальным — что долг есть и сколько месяцев, ни в одном ответе суммы нет', async () => {
    const card = async (who: string) => (await call(who, 'GET', `/tasks/${ids.task}`)).body;
    expect((await card('dir')).fieldWork).toMatchObject({ debt: 5400, months: 4 });
    expect((await card('dir')).description).toContain('Есть долг, месяцев: 4.');
    for (const who of ['disp', 'chief', 'el']) {
      expect((await card(who)).fieldWork, who).toMatchObject({ debt: null, months: 4 });
      const list = (await call(who, 'GET', '/tasks?limit=50')).body;
      expect(list.items.some((x: { id: string }) => x.id === ids.task), who).toBe(true);
      expect(JSON.stringify([await card(who), list]), who).not.toMatch(/5\s?400/);
      expect(JSON.stringify((await call(who, 'GET', `/tasks/${ids.task}/history`)).body), who).not.toMatch(/5\s?400/);
    }
    // Подключение к базе общее: после запроса директора отметка в нём не остаётся.
    expect((await Promise.all(Array.from({ length: 12 }, (_, i) => card(i % 2 ? 'dir' : 'disp')))).map((x) => x.fieldWork.debt))
      .toEqual(Array.from({ length: 12 }, (_, i) => (i % 2 ? 5400 : null)));
  });
});

describe.skipIf(!url)('«возможная авария»', () => {
  it('работы по электроэнергии в доме не считаются обращениями', async () => {
    const { rows } = await t.admin.query(`select house_id from core.house_links l join core.services s on s.org_id = l.org_id where s.id = $1`, [ids.zheu]);
    const houseId = rows[0].house_id;
    const wt = (await call('admin', 'POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 120, serviceId: ids.zheu })).body.id;
    const make = async () => (await call('disp', 'POST', '/tasks', { workTypeId: wt, title: 'Течь', address: { text: 'ул. Выдуманная, 1', houseId } })).body.id;
    const own = await t.admin.query(`select count(*)::int as n from core.task_field_work f join core.tasks x on x.id = f.task_id
      where x.house_id = $1 and x.status <> 'cancelled'`, [houseId]);
    expect(own.rows[0].n).toBeGreaterThanOrEqual(1);
    await make();
    const second = await make();
    expect((await call('disp', 'GET', `/tasks/${second}`)).body.emergencyGroup ?? null).toBeNull();
    const third = await make();
    expect((await call('disp', 'GET', `/tasks/${third}`)).body.emergencyGroup).toBeTruthy();
    const marked = await t.admin.query(`select 1 from core.task_field_work f join core.tasks x on x.id = f.task_id where x.emergency_group is not null`);
    expect(marked.rowCount).toBe(0);
  });
});
