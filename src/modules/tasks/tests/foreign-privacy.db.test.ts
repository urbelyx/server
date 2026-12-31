// Дома других организаций и закрытые данные жителя: рабочий до принятия их не видит, опасность не закрывается контактами. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { setOwnSections, setScopeRules } from '../../houses/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { visible } from '../../../testing/visible.ts';

let t: TestDb;
let orgId: string;
const id: Record<string, string> = {};
const house: Record<string, string> = {};
const call = (n: string, m: string, p: string, b?: unknown) => t.api.call(n, m, p, b);
const SECRET = /Секретн|Иванова|кв\. 5|1234|Скрытая|Кузнецова/;
const PRIVATE = { title: 'Иванова просит', description: 'Секретный текст', applicantPhone: '+70000001234' };
const block = (foreignToDispatcher: boolean) => withOrg(t.appPool, orgId, (db) => setScopeRules(db, orgId, { foreignToDispatcher }));

async function withKey(who: string, path: string, key: string, body: object) {
  await call(who, 'GET', '/me');
  const token = (t.api as unknown as { tokens: Map<string, string> }).tokens.get(who);
  const res = await t.api.app.inject({ method: 'POST', url: path, payload: body, headers: { authorization: `Bearer ${token}`, 'idempotency-key': key } });
  return { status: res.statusCode, body: res.json(), text: res.body };
}
async function person(name: string, roles: string[], memberships: object[] = []) {
  id[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', id[name]!, name);
}
const create = async (workTypeId = id.heat) =>
  (await call('disp', 'POST', '/tasks', { workTypeId, ...PRIVATE, address: { houseId: house.uk, text: 'Скрытая 1, позвонить', premise: 'кв. 5' } })).body;

async function seed() {
  await call('admin', 'PATCH', '/settings', { emergencyThreshold: 100 });
  const token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await call('admin', 'POST', '/services', { title: 'Диспетчерская', deliveryMode: 'via_master', isDefault: true });
  id.z1 = (await call('admin', 'POST', '/services', { title: 'ЖЭУ-1', deliveryMode: 'via_master' })).body.id;
  id.heat = (await call('admin', 'POST', '/work-types', { code: 'heat', title: 'Отопление', dueMinutes: 4320 })).body.id;
  id.gas = (await call('admin', 'POST', '/work-types', { code: 'gas', title: 'Запах газа', dueMinutes: 60 })).body.id;
  const items = [{ externalId: 'uk', active: true, address: { text: 'Район 8, Выдуманная ул, д.3', street: 'Выдуманная ул', number: '3' } }];
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items }, token);
  const { rows } = await t.admin.query(`select external_id e, house_id h from core.house_links where org_id = $1`, [orgId]);
  for (const r of rows) house[r.e] = r.h;
  await call('admin', 'PUT', '/houses/services', { items: [{ houseId: house.uk, serviceId: id.z1 }] });
  await withOrg(t.appPool, orgId, (db) => setOwnSections(db, orgId, ['Район 1']));
  id.uk = (await call('admin', 'POST', '/partners', { title: 'УК «Пример»', kinds: ['management'], sections: ['Район 8'], phone: '0-00-02', contactChecked: true })).body.id;
  await person('disp', ['dispatcher']);
  await person('chief', ['chief'], [{ serviceId: id.z1, position: 'chief' }]);
  await person('worker', ['worker'], [{ serviceId: id.z1, position: 'worker' }]);
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест закрытых данных чужих домов');
  await seed();
});
afterAll(async () => t?.close());

describe.skipIf(!url)('рабочий до принятия', () => {
  it('ни один ответ о чужом доме не отдаёт данные жителя; диспетчер и начальник видят всё; после принятия открыто', async () => {
    const task = await create();
    expect(task.serviceId).toBe(id.z1);
    const asWorker = (m: string, p: string, b?: unknown) => call('worker', m, p, b);
    const brief = await asWorker('GET', '/me/offers');
    expect(JSON.stringify(brief.body)).toContain('Отопление');
    const replies = [brief, await asWorker('GET', `/tasks/${task.id}`), await asWorker('GET', '/tasks'), await asWorker('GET', '/tasks?available=true'),
      await asWorker('GET', '/tasks?q=1234'), await asWorker('GET', `/houses/${house.uk}/standing`), await asWorker('GET', `/houses/${house.uk}/card`),
      await asWorker('POST', `/tasks/${task.id}/referral`, { kind: 'contacts', partnerId: id.uk })];
    for (const r of replies) expect(visible(r.body)).not.toMatch(SECRET);
    expect([replies[1]!.status, replies[7]!.status]).toEqual([404, 403]);
    for (const who of ['disp', 'chief']) expect((await call(who, 'GET', `/tasks/${task.id}`)).body).toMatchObject(PRIVATE);
    expect((await asWorker('POST', `/tasks/${task.id}/take`)).body).toMatchObject({ applicantPhone: PRIVATE.applicantPhone, address: { premise: 'кв. 5' } });
  });

  it('повтор «передано»: имя принявшего и заметка в сохранённый ответ не попадают', async () => {
    await call('admin', 'POST', '/agreements', { partnerId: id.uk, performer: 'partner', houses: 'partner', basis: 'Выдуманный договор', validFrom: '2026-01-01', referralAllowed: true });
    const task = await create();
    const body = { kind: 'passed', partnerId: id.uk, acceptedBy: 'Кузнецова', note: 'Секретная заметка' };
    const send = () => withKey('disp', `/tasks/${task.id}/referral`, 'key-referral-0001', body);
    expect((await send()).body).toMatchObject({ resolution: 'passed_to_partner', referral: { acceptedBy: 'Кузнецова' } });
    const { rows } = await t.admin.query(`select response::text r from core.operation_keys where org_id = $1 and key = 'key-referral-0001'`, [orgId]);
    expect(rows).toHaveLength(1);
    expect(visible(rows[0].r)).not.toMatch(SECRET);
    // Диспетчер заявку видит — повтор отдаёт ему всё.
    expect(await send()).toMatchObject({ status: 200, body: { referral: { acceptedBy: 'Кузнецова', note: 'Секретная заметка' }, applicantPhone: PRIVATE.applicantPhone } });
  });
});

describe.skipIf(!url)('опасность в заявке чужого дома', () => {
  const contacts = async (taskId: string) => {
    const r = await call('disp', 'POST', `/tasks/${taskId}/referral`, { kind: 'contacts', partnerId: id.uk });
    return [r.status, r.body.code];
  };

  it.each([['запрет выключен', false], ['запрет включён', true]])('%s: дописали опасность или выбрали опасный вид работ — контактами не закрыть', async (_n, on) => {
    await block(on);
    const edited = await create();
    const r = await call('disp', 'PATCH', `/tasks/${edited.id}`, { description: 'В подъезде пахнет газом' });
    expect(r.body.hazard).toBe('gas');
    const classified = await create();
    expect((await call('disp', 'POST', `/tasks/${classified.id}/classify`, { workTypeId: id.gas })).body.hazard).toBe('gas');
    for (const x of [edited, classified]) {
      expect(await contacts(x.id)).toEqual([409, 'emergency_task']);
      expect((await call('disp', 'GET', `/tasks/${x.id}`)).body).toMatchObject({ status: 'new', resolution: null });
    }
    // Без опасности — как прежде.
    expect((await contacts((await create()).id))[0]).toBe(200);
  });
});
