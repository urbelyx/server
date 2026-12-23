import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { withOrg } from '../../../db/pool.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { taskFromCall } from '../../tasks/index.ts';
import { runPush, type Sender } from '../index.ts';

let t: TestDb;
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const sent: { token: string; data: Record<string, string> }[] = [];
const sender: Sender = { send: async (m) => (sent.push(m), m.token.startsWith('dead') ? { ok: false, dead: true, status: 404 } : { ok: true }) };
const quiet = { warn: () => undefined };
const run = () => runPush(t.appPool, sender, quiet);

async function person(name: string, roles: string[], memberships: object[]) {
  const id = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id as string;
  await t.api.enroll('admin', id, name);
  return id;
}
const device = (who: string, token: string) => call(who, 'PUT', '/me/device', { provider: 'fcm', token });

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  await seedOrg(t, 'Тест уведомления');
  ids.svc = (await call('admin', 'POST', '/services', { title: 'ЖЭУ push', deliveryMode: 'manual' })).body.id;
  ids.w = await person('nw', ['worker'], [{ serviceId: ids.svc, position: 'worker' }]);
  ids.m = await person('nm', ['master'], [{ serviceId: ids.svc, position: 'master' }]);
  const given = await call('admin', 'POST', `/services/${ids.svc}/stand-ins`, { personId: ids.m, kind: 'acceptance', reason: 'Проверка' });
  expect(given.status).toBe(201);
  await person('nd', ['dispatcher'], []);
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'push', title: 'Течь крана', dueMinutes: 120, serviceId: ids.svc })).body.id;
  await run(); // старое не шлётся повторно
  sent.length = 0;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('уведомления сотрудникам', () => {
  it('новая без исполнителя — мастеру; назначили — исполнителю; без адреса и телефона; одно событие — один раз', async () => {
    expect((await device('nw', 'worker-token-aaaaaaaaaaaaaaaa')).status).toBe(204);
    expect((await device('nm', 'master-token-aaaaaaaaaaaaaaaa')).status).toBe(204);
    const task = (await call('nd', 'POST', '/tasks', {
      workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Тайная, 5' }, applicantPhone: '+79990001122' })).body;
    expect(await run()).toBe(1);
    expect(sent[0]).toMatchObject({ token: 'master-token-aaaaaaaaaaaaaaaa', data: { type: 'unassigned', number: String(task.number), body: 'Течь крана' } });
    await call('nm', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w });
    expect(await run()).toBe(1);
    expect(sent[1]).toMatchObject({ token: 'worker-token-aaaaaaaaaaaaaaaa', data: { type: 'assigned', taskId: task.id } });
    expect(JSON.stringify(sent)).not.toMatch(/Тайная|9990001122/);
    expect(await run()).toBe(0);
    await call('nw', 'POST', `/tasks/${task.id}/complete`, { note: 'ok' });
    expect(await run()).toBe(1);
    expect(sent[2]?.data.type).toBe('review');
  });

  it('после выхода уведомления не идут; мёртвый ключ удаляется; автор действия не получает', async () => {
    await device('nm', 'dead-token-aaaaaaaaaaaaaaaaaaa');
    await call('nw', 'POST', '/auth/logout');
    sent.length = 0;
    const task = (await call('nd', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Вторая, 1' } })).body;
    await run();
    await call('nd', 'POST', `/tasks/${task.id}/assign`, { assigneeId: ids.w });
    await run();
    expect(sent.map((s) => s.data.type)).toEqual(['unassigned', 'unassigned']);
    const left = await t.admin.query(`select token from core.push_devices where person_id = $1`, [ids.m]);
    expect(left.rows.map((r) => r.token)).toEqual(['master-token-aaaaaaaaaaaaaaaa']);
  });
});

describe.skipIf(!url)('сигнал не теряется', () => {
  it('больше тысячи событий за полчаса не закрывают дорогу новым', async () => {
    await device('nm', 'master-token-bbbbbbbbbbbbbbbb');
    const { rows } = await t.admin.query(`select org_id from core.services where id = $1`, [ids.svc]);
    await t.admin.query(
      `with j as (insert into audit.journal (org_id, action, object_type, object_id, details, created_at)
         select $1, 'tasks.created', 'task', gen_random_uuid(), '{}', now() - interval '1 minute' from generate_series(1, 1100) returning id)
       insert into core.push_handled (org_id, journal_id) select $1, id from j`, [rows[0].org_id]);
    sent.length = 0;
    await call('nd', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Третья, 1' } });
    await run();
    expect(sent.map((s) => s.data.type)).toContain('unassigned');
  });

  it('«возможная авария»: последнее обращение пришло закрытым — сигнал начальнику по открытой задаче', async () => {
    await person('nc', ['chief'], [{ serviceId: ids.svc, position: 'chief' }]);
    await device('nc', 'chief-token-aaaaaaaaaaaaaaaaa');
    const { rows } = await t.admin.query(`select org_id from core.services where id = $1`, [ids.svc]);
    const orgId = rows[0].org_id as string;
    const token = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
    const push = (path: string, body: object) =>
      t.api.raw('POST', path, { connector: 'accounting', readAt: new Date().toISOString(), ...body }, token);
    await push('/integration/houses', { items: [{ externalId: 'h1', address: { text: 'ул. Общая, 1' }, active: true }] });
    const houseId = (await t.admin.query(`select house_id from core.house_links where org_id = $1`, [orgId])).rows[0].house_id;
    const open = [];
    for (let i = 0; i < 2; i++) {
      open.push((await call('nd', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Общая, 1', houseId } })).body.id);
    }
    await run();
    sent.length = 0;
    await call('admin', 'PATCH', '/settings', { honorDispatcherClosed: true });
    await withOrg(t.appPool, orgId, (db) => taskFromCall(db, orgId, null as unknown as string, {
      sourceId: 'accounting:c1', receivedAt: new Date().toISOString(), workTypeId: ids.wt!, serviceId: ids.svc!, topicLabel: 'Течь', text: null,
      address: { text: 'ул. Общая, 1', houseId }, applicantPhone: null, externalDueAt: null, state: 'dispatcher_closed',
    }, null));
    await run();
    const alarm = sent.filter((s) => s.data.type === 'emergency');
    expect(alarm.map((s) => s.token)).toEqual(['chief-token-aaaaaaaaaaaaaaaaa']);
    expect(open).toContain(alarm[0]!.data.taskId);
  });
});
