import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { url } from '../../../testing/db.ts';
import { closeSignals, openSignal } from '../index.ts';
import { Kit } from './kit.ts';

let k: Kit;
const everyone = ['d1', 'd2', 'chief', 'boss'];
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест никого нет');
  await k.person('d1', ['dispatcher']);
  await k.person('d2', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('boss', ['director']);
  await k.person('staff', ['personnel']);
  await k.person('worker', ['worker'], 'worker');
});
afterAll(async () => k?.close());

describe.skipIf(!url)('смена не заполнена', () => {
  it('сигнал всем доступным диспетчерам, отсутствие дежурного записано', async () => {
    const task = await k.phoneCall('Непонятно что', null, null);
    expect(await k.run()).toEqual(['d1:unclassified', 'd2:unclassified']);
    const s = await k.signal('unclassified', task);
    expect(s).toMatchObject({ no_duty: true, unreached: false });
    const j = await k.sql(`select details from audit.journal where action = 'signals.step' and object_id = $1`, [s.id]);
    expect(j.rows[0].details.noDuty).toBe(true);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [task]);
  });
});

describe.skipIf(!url)('недоступны вообще все', () => {
  it('сигнал не теряется: идёт всем ответственным несмотря на отсутствие, помечен и повторяется, пока не примут', async () => {
    for (const who of everyone) await k.absent(who);
    const task = await k.phoneCall('Пахнет газом', k.ids.wt);
    expect(await k.run()).toEqual(['boss:emergency', 'chief:emergency', 'd1:emergency', 'd2:emergency']);
    const s = await k.signal('emergency', task);
    expect(s).toMatchObject({ unreached: true, ended_at: null });
    expect(await k.run(11)).toHaveLength(4);
    expect(await k.run(22)).toHaveLength(4);
    await k.back('d2');
    expect(await k.run(33)).toEqual(['d2:emergency']);
    expect((await k.signal('emergency', task)).unreached).toBe(false);
    for (const who of everyone) await k.back(who);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [task]);
  });

  it('в организации нет ни одного получателя: сигнал остаётся открытым и находит первого, кто появится', async () => {
    const list = everyone.map((w) => k.ids[w]);
    await k.sql(`update core.people set active = false where id = any($1::uuid[])`, [list]);
    const task = await k.phoneCall('Пахнет газом', k.ids.wt);
    expect(await k.run()).toEqual([]);
    expect(await k.signal('emergency', task)).toMatchObject({ unreached: true, ended_at: null });
    await k.sql(`update core.people set active = true where id = any($1::uuid[])`, [list]);
    expect(await k.run(11)).not.toEqual([]);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [task]);
  });

  it('принять работу некому: ответственному за сотрудников; задача ждёт, сама не закрывается', async () => {
    await k.absent('chief');
    const task = await k.phoneCall('Нет отопления', k.ids.wt, null);
    await k.sql(`update core.tasks set status = 'done', done_at = now(), assignee_id = $2 where id = $1`, [task, k.ids.worker]);
    const to = await k.run();
    expect(to).toContain('staff:review');
    expect(to).not.toContain('worker:review');
    expect((await k.call('d1', 'GET', `/tasks/${task}`)).body.status).toBe('done');
    const mine = (await k.call('staff', 'GET', '/signals')).body.items[0];
    expect(mine).toMatchObject({ kind: 'review', addressText: null, unreached: true, canAccept: true });
    await k.back('chief');
  });
});

describe.skipIf(!url)('сбои', () => {
  it('Firebase не отвечал — уведомление уходит, когда связь вернулась, один раз', async () => {
    k.broken = true;
    const task = await k.phoneCall('Пахнет газом', k.ids.wt, null);
    expect(await k.run()).toEqual([]);
    k.broken = false;
    expect(await k.run(1)).toEqual(['chief:emergency', 'd1:emergency', 'd2:emergency']);
    expect(await k.run(2)).toEqual([]);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [task]);
  });

  it('Firebase молчал четверть часа — об аварии сообщает в первые же полминуты после возвращения связи', async () => {
    k.broken = true;
    const task = await k.phoneCall('Пахнет газом', k.ids.wt, null);
    for (let min = 0; min < 15; min++) expect(await k.run(min)).toEqual([]);
    k.broken = false;
    expect(await k.run(14.5)).toEqual(expect.arrayContaining(['chief:emergency', 'd1:emergency', 'd2:emergency']));
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [task]);
  });

  it('две проверки одновременно не шлют дважды', async () => {
    const task = await k.phoneCall('Пахнет газом', k.ids.wt, null);
    await Promise.all([k.run(), k.run(), k.run()]);
    const { rows } = await k.sql(`select r.person_id, count(*)::int as n from core.signal_recipients r join core.signals s on s.id = r.signal_id
      where s.task_id = $1 and s.kind = 'emergency' group by 1`, [task]);
    expect(rows.map((r) => r.n)).toEqual([1, 1, 1]);
    await k.sql(`update core.tasks set status = 'closed' where id = $1`, [task]);
  });
});

describe.skipIf(!url)('сигналы других частей ядра', () => {
  it('повторное открытие — тот же сигнал; названные люди, без задачи; закрытие', async () => {
    const subjectId = '00000000-0000-4000-8000-000000000001';
    const open = () => withOrg(k.t.appPool, k.orgId, (db) => openSignal(db, {
      orgId: k.orgId, kind: 'outage_check', taskId: null, subjectId, serviceId: k.ids.svc!, personIds: [k.ids.chief!] }));
    const first = await open();
    expect((await k.run()).filter((x) => x.endsWith('outage_check'))).toEqual(['chief:outage_check']);
    expect(await open()).toBe(first);
    expect((await k.run()).filter((x) => x.endsWith('outage_check'))).toEqual([]);
    const item = (await k.call('chief', 'GET', '/signals')).body.items.find((x: { id: string }) => x.id === first);
    expect(item).toMatchObject({ taskId: null, subjectId, title: 'Уточните отключение' });
    const close = () => withOrg(k.t.appPool, k.orgId, (db) => closeSignals(db, { kind: 'outage_check', subjectId, reason: 'restored' }));
    expect(await close()).toBe(1);
    expect(await close()).toBe(0);
  });
});

describe.skipIf(!url)('часы ядра отстают от часов базы', () => {
  it('только что назначенный заместитель получает сигнал сразу', async () => {
    const svc = (await k.call('admin', 'POST', '/services', { title: 'ЖЭУ часы', deliveryMode: 'manual' })).body.id;
    await k.person('clockdep', ['master'], 'master', svc);
    const wt = (await k.call('admin', 'POST', '/work-types', { code: 'clk', title: 'Часы', dueMinutes: 60, serviceId: svc })).body.id;
    await k.sql(`insert into core.delegations (org_id, service_id, person_id, kind, starts_at, reason, created_by)
      values ($1, $2, $3, 'deputy', now(), 'Тест', $3)`, [k.orgId, svc, k.ids.clockdep]);
    const task = (await k.call('d1', 'POST', '/tasks', { workTypeId: wt, title: 'Часы', address: { text: 'ул. Выдуманная, 77' }, description: 'Пахнет газом' })).body.id;
    expect(task).toBeTruthy();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 60_000 });
    try {
      await k.run('as_scheduled');
    } finally {
      vi.useRealTimers();
    }
    expect(k.sent.filter((s) => s.data.taskId === task).map((s) => s.who)).toContain('clockdep');
  });
});

describe.skipIf(!url)('свою работу не принимает никто', () => {
  it('сделал мастер, а заявку потом записали на другого: о приёмке зовут не его, даже если больше некого', async () => {
    const svc = (await k.call('admin', 'POST', '/services', { title: 'ЖЭУ своя работа', deliveryMode: 'manual' })).body.id;
    await k.person('doer', ['chief'], 'chief', svc);
    await k.person('hand', ['worker'], 'worker', svc);
    const wt = (await k.call('admin', 'POST', '/work-types', { code: 'own', title: 'Своя работа', dueMinutes: 60, serviceId: svc })).body.id;
    const id = (await k.call('d1', 'POST', '/tasks', { workTypeId: wt, title: 'Кран', address: { text: 'ул. Выдуманная, 78' } })).body.id;
    await k.sql(`update core.tasks set status = 'done', done_at = now(), assignee_id = $2 where id = $1`, [id, k.ids.hand]);
    await k.sql(`insert into audit.journal (org_id, actor_id, action, object_type, object_id, details) values ($1, $2, 'tasks.complete', 'task', $3, '{}')`, [k.orgId, k.ids.doer, id]);
    await k.run();
    await k.run(25 * 60);
    const { rows } = await k.sql(`select distinct r.person_id from core.signal_recipients r join core.signals s on s.id = r.signal_id where s.task_id = $1 and s.kind = 'review'`, [id]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.person_id)).not.toContain(k.ids.doer);
  });
});
