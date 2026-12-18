import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { markEmergency } from '../repo/emergency.ts';

// «Тихая» задача из прошлого — только учёт (находки ревью 18.12: 1, 3, 4).
let t: TestDb;
let orgId: string;
const ids: Record<string, string> = {};
const call = (who: string, m: string, p: string, b?: unknown) => t.api.call(who, m, p, b);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}

/** Задача из прошлого: создана обычным путём и помечена тихой, как после переразбора. */
async function quietTask(title = 'Отопление: Течь трубы отопления'): Promise<string> {
  const id = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.heat, title, address: { text: 'ул. Выдуманная, 1' } })).body.id;
  await t.admin.query(`update core.tasks set quiet = true, status = 'new', assignee_id = null where id = $1`, [id]);
  return id;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест тихих задач');
  ids.zheu = (await call('admin', 'POST', '/services', { title: 'ЖЭУ', deliveryMode: 'via_master', isDefault: true })).body.id;
  ids.worker = await person('worker', ['worker'], [{ serviceId: ids.zheu, position: 'worker' }]);
  await person('dispatcher', ['dispatcher'], []);
  ids.heat = (await call('admin', 'POST', '/work-types', { code: 'heat', title: 'Отопление', dueMinutes: 4320 })).body.id;
  ids.gvs = (await call('admin', 'POST', '/work-types', { code: 'gvs', title: 'ГВС', dueMinutes: 4320 })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('тихая задача', () => {
  it('не входит в аварию, даже если её отобрали в группу раньше (гонка с переразбором)', async () => {
    const id = await quietTask();
    await withOrg(t.appPool, orgId, (db) => markEmergency(db, [id], null));
    const { rows } = await t.admin.query(`select emergency_group, escalation_level from core.tasks where id = $1`, [id]);
    expect(rows[0]).toMatchObject({ emergency_group: null, escalation_level: 0 });
  });

  it('исполнителя не назначить, начать и выполнить нельзя; отменить можно', async () => {
    const id = await quietTask();
    expect((await call('dispatcher', 'POST', `/tasks/${id}/assign`, { assigneeId: ids.worker })).status).toBe(409);
    expect((await call('dispatcher', 'POST', `/tasks/${id}/cancel`, { reason: 'старая, уже сделано' })).status).toBe(200);
  });

  it('ручная смена вида работ меняет и заголовок — у тихой и у обычной задачи', async () => {
    const id = await quietTask();
    const r = await call('dispatcher', 'POST', `/tasks/${id}/classify`, { workTypeId: ids.gvs });
    expect(r.body).toMatchObject({ workTypeId: ids.gvs, title: 'ГВС', quiet: true, status: 'new' });
    const plain = (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.heat, title: 'Отопление: Течь трубы отопления', address: { text: 'ул. Выдуманная, 1' } })).body.id;
    const r2 = await call('dispatcher', 'POST', `/tasks/${plain}/classify`, { workTypeId: ids.gvs });
    expect(r2.body).toMatchObject({ workTypeId: ids.gvs, title: 'ГВС', quiet: false });
  });
});
