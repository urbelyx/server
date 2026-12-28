import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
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
    // Выполнено — это сигнал о приёмке (modules/signals), второго уведомления отсюда нет.
    await call('nw', 'POST', `/tasks/${task.id}/complete`, { note: 'ok' });
    expect(await run()).toBe(0);
  });

  it('заместитель получает уведомления службы наравне с мастером, после замещения — нет', async () => {
    const got = async () => {
      sent.length = 0;
      await call('nd', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Третья, 1' } });
      await run();
      return sent.filter((x) => x.data.type === 'unassigned').map((x) => x.token.split('-')[0]).sort();
    };
    const stand = await call('admin', 'POST', `/services/${ids.svc}/stand-ins`, { personId: ids.w, kind: 'deputy', reason: 'Проверка' });
    expect(await got()).toEqual(['master', 'worker']);
    await call('admin', 'POST', `/services/${ids.svc}/stand-ins/${stand.body.id}/end`, { reason: 'Проверка' });
    expect(await got()).toEqual(['master']);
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
  it('на одной записи ядро ошибается: остальные уходят, и ни одно уведомление не повторяется', async () => {
    await device('nm', 'master-token-cccccccccccccccc');
    await run();
    sent.length = 0;
    const create = async () => (await call('nd', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text: 'ул. Четвёртая, 1' } })).body.id as string;
    const tasks = [await create(), await create(), await create()];
    const { rows } = await t.admin.query(`select id from audit.journal where object_id = $1 and action = 'tasks.created'`, [tasks[1]]);
    await t.admin.query(`create function test_bad_push() returns trigger language plpgsql as $$ begin raise exception 'сбой'; end $$`);
    await t.admin.query(`create trigger test_bad_push before update on core.push_handled for each row when (new.journal_id = '${rows[0].id}') execute function test_bad_push()`);
    try {
      for (let i = 0; i < 3; i++) await run().catch(() => undefined);
    } finally {
      await t.admin.query('drop function test_bad_push cascade');
    }
    expect(sent.filter((s) => s.token.includes('cccc')).map((s) => s.data.taskId).sort()).toEqual([...tasks].sort());
  });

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
});
