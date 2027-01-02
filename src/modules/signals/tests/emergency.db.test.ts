import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runPushFor } from '../../push/index.ts';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест авария');
  await k.person('duty', ['dispatcher']);
  await k.person('next', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('deputy', ['master'], 'master');
  await k.person('boss', ['director']);
  await k.person('worker', ['worker'], 'worker');
  await k.sql(`insert into core.delegations (org_id, service_id, person_id, kind, starts_at, reason, created_by)
    values ($1, $2, $3, 'deputy', now() - interval '1 hour', 'Тест', $4)`, [k.orgId, k.ids.svc, k.ids.deputy, k.ids.chief]);
  await k.shift('duty', -60, 50);
  await k.shift('next', 50, 600);
});
afterAll(async () => k?.close());

let id = '';
let task = '';

describe.skipIf(!url)('аварийный сигнал', () => {
  it('признак опасности в тексте: дежурному и начальнику сразу, без адреса; повторно не шлётся', async () => {
    task = await k.phoneCall('В подъезде сильно пахнет газом', k.ids.wt);
    expect(await k.run()).toEqual(['chief:emergency', 'duty:emergency']);
    expect(JSON.stringify(k.sent)).not.toMatch(/Выдуманная|газом/);
    expect(await k.run()).toEqual([]);
    id = (await k.signal('emergency')).id;
    expect((await k.sql(`select hazard, original_text, original_topic from core.tasks where id = $1`, [task])).rows[0])
      .toEqual({ hazard: 'gas', original_text: 'В подъезде сильно пахнет газом', original_topic: 'Отопление' });
  });

  it('никто не принял: через 5 минут шире, ещё через 10 — директору, дальше повтор всем', async () => {
    expect(await k.run(4)).toEqual([]);
    expect(await k.run(6)).toEqual(['chief:emergency', 'deputy:emergency', 'duty:emergency', 'next:emergency']);
    expect(await k.run(17)).toEqual(['boss:emergency']);
    // Директор наблюдает: видит аварию, но вызовы не останавливает (решение 67).
    expect((await k.call('boss', 'GET', '/signals')).body.items[0]).toMatchObject({ id, mine: true, state: 'open', canAccept: false, canRelease: false });
    expect((await k.call('boss', 'POST', `/signals/${id}/accept`)).status).toBe(403);
    expect(await k.run(28)).toHaveLength(5);
    expect(await k.run(39)).toHaveLength(5);
  });

});

describe.skipIf(!url)('аварийный сигнал приняли', () => {
  it('доставка — не принятие; принял — остальным больше не шлётся; второй принять не может', async () => {
    const seen = (await k.call('duty', 'GET', '/signals')).body.items[0];
    expect(seen).toMatchObject({ id, state: 'open', acceptedBy: null, canAccept: true, addressText: 'ул. Выдуманная, 1' });
    expect(seen.recipients.find((r: { name: string }) => r.name === 'Тест duty').sentAt).toBeTruthy();
    expect((await k.call('worker', 'POST', `/signals/${id}/accept`)).status).toBe(404);
    const ok = await k.call('duty', 'POST', `/signals/${id}/accept`);
    expect(ok.body).toMatchObject({ state: 'accepted', acceptedBy: { name: 'Тест duty' }, canRelease: true });
    const second = await k.call('chief', 'POST', `/signals/${id}/accept`);
    expect([second.status, second.body.code]).toEqual([409, 'already_accepted']);
    expect(await k.run(10)).toEqual([]);
  });

  it('приняли, а дело стоит: через 15 минут сигнал снова идёт', async () => {
    const to = await k.run(16);
    expect(to).toContain('duty:emergency');
    expect((await k.signal('emergency')).accepted_by).toBeNull();
  });

  it('смена кончилась: незаконченная авария сама переходит новому дежурному', async () => {
    await k.call('duty', 'POST', `/signals/${id}/accept`);
    await k.sql(`update core.tasks set status = 'in_progress', assignee_id = '${k.ids.worker}' where id = $1`, [task]);
    expect(await k.run(20)).toEqual([]);
    const to = await k.run(55);
    expect(to).toEqual(['chief:emergency', 'next:emergency']);
    expect(k.sent[0]!.data.title).toContain('Передано со смены');
    expect(await k.signal('emergency')).toMatchObject({ accepted_by: null, handover_from: k.ids.duty });
  });

  it('работы закончены — сигнал закрывается сам; всё видно в истории задачи', async () => {
    await k.sql(`update core.tasks set status = 'closed', received_at = now() - interval '5 hours' where id = $1`, [task]);
    await k.run(60);
    expect(await k.signal('emergency')).toMatchObject({ end_reason: 'cause_gone' });
    const items = (await k.call('duty', 'GET', `/tasks/${task}/history`)).body.items.map((x: { action: string }) => x.action);
    expect(items).toEqual(expect.arrayContaining(['signal_accepted', 'signal_handover']));
  });
});

describe.skipIf(!url)('одна подтверждённая авария — одно уведомление', () => {
  it('порог сообщается один раз, повторы молчат; каждое обращение остаётся отдельной задачей', async () => {
    await k.run();
    await k.phoneCall('Нет отопления', k.ids.wt);
    await k.phoneCall('Нет отопления', k.ids.wt);
    expect((await k.run()).filter((x) => x.endsWith('emergency'))).toEqual([]);
    await k.phoneCall('Нет отопления', k.ids.wt);
    expect((await k.run()).filter((x) => x.endsWith('emergency'))).toEqual(['chief:emergency', 'duty:emergency']);
    await k.phoneCall('Нет отопления', k.ids.wt);
    // Простой повтор дополняет ту же запись: десять жителей — не десять тревог.
    expect((await k.run()).filter((x) => x.endsWith('emergency'))).toEqual([]);
    const s = await k.signal('emergency');
    expect(s.reports).toBe(4);
    expect((await k.call('duty', 'POST', `/signals/${s.id}/confirm`)).body).toMatchObject({ confirmed: true, state: 'accepted' });
    const fifth = await k.phoneCall('Нет отопления', k.ids.wt);
    expect((await k.run()).filter((x) => x.endsWith('emergency'))).toEqual([]);
    expect(await k.signal('emergency')).toMatchObject({ id: s.id, reports: 5 });
    expect((await k.call('duty', 'GET', `/tasks/${fifth}`)).body).toMatchObject({ emergencyConfirmed: true, status: 'new' });
    expect((await k.call('duty', 'GET', '/tasks?emergency=true')).body.items).toHaveLength(5);
  });

  it('обращение о другой поломке к подтверждённой аварии не прячется', async () => {
    const other = await k.phoneCall('Не закрывается дверь', k.ids.wt2);
    expect((await k.call('duty', 'GET', `/tasks/${other}`)).body.emergencyGroup).toBeNull();
    const gas = await k.phoneCall('Пахнет газом', k.ids.wt2);
    expect((await k.run()).filter((x) => x.endsWith('emergency'))).toEqual(['chief:emergency', 'duty:emergency']);
    expect((await k.end(gas, 'dismiss', {}, 'worker')).status).toBe(403);
    expect((await k.end(gas, 'dismiss')).body.state).toBe('ended');
    expect((await k.run()).filter((x) => x.endsWith('emergency'))).toEqual([]);
  });
});

describe.skipIf(!url)('опасность при неизвестной теме', () => {
  it('идёт аварийным порядком, а не ждёт разбора; сняли пометку — обычный разбор', async () => {
    const id = await k.phoneCall('Пахнет газом', null, null);
    expect(await k.run()).toEqual(['duty:emergency']);
    await k.end(id, 'dismiss');
    expect(await k.run()).toEqual(['duty:unclassified']);
  });
});

describe.skipIf(!url)('новая опасность не прячется за подтверждённой аварией', () => {
  it('тот же дом и вид работ: газ сообщается; о газе в том же подвале после подтверждения молчит, без места и о запертом человеке — нет', async () => {
    const house = (await k.sql(`insert into core.houses (org_id, address) values ($1, '{"text":"ул. Выдуманная, 3"}') returning id`, [k.orgId])).rows[0].id;
    const call = (text: string) => k.phoneCall(text, k.ids.wt, house);
    const emergencies = async () => (await k.run()).filter((x) => x === 'duty:emergency').length;
    const confirm = async (id: string) => k.call('duty', 'POST', `/signals/${(await k.signal('emergency', id)).id}/confirm`);
    const first = await call('Прорвало трубу, хлещет кипяток');
    expect(await emergencies()).toBe(1);
    expect((await confirm(first)).status).toBe(200);
    const gas = await call('Пахнет газом в подвале');
    expect(await emergencies()).toBe(1);
    expect((await confirm(gas)).status).toBe(200);
    await call('В подвале пахнет газом');
    expect(await emergencies()).toBe(0);
    await call('Пахнет газом');
    expect(await emergencies()).toBe(1);
    await call('Застряли в лифте, не можем выйти');
    expect(await emergencies()).toBe(1);
  });
});

describe.skipIf(!url)('одно событие — одно уведомление', () => {
  it('об опасной заявке зовёт только сигнал, «без исполнителя» о ней не приходит', async () => {
    const types: string[] = [];
    const push = async () => {
      types.length = 0;
      await runPushFor(k.t.appPool, k.orgId, { send: async (m) => (types.push(m.data.type!), { ok: true }) }, { warn: () => undefined });
      return types;
    };
    await push();
    await k.phoneCall('Пахнет газом', k.ids.wt);
    expect(await push()).not.toContain('unassigned');
    expect(await k.run()).toContain('duty:emergency');
    await k.phoneCall('Капает кран', k.ids.wt2);
    expect(await push()).toContain('unassigned');
  });
});

describe.skipIf(!url)('обращение пришло уже закрытым', () => {
  it('третье по дому добрало порог: сигнал по открытым задачам', async () => {
    const house = (await k.sql(`insert into core.houses (org_id, address) values ($1, '{"text":"ул. Выдуманная, 2"}') returning id`, [k.orgId])).rows[0].id;
    await k.call('admin', 'PATCH', '/settings', { honorDispatcherClosed: true });
    const open = [await k.phoneCall('Нет отопления', k.ids.wt, house), await k.phoneCall('Нет отопления', k.ids.wt, house)];
    await k.run();
    await k.phoneCall('Нет отопления', k.ids.wt, house, 'dispatcher_closed');
    expect((await k.run()).filter((x) => x.endsWith('emergency'))).toEqual(['chief:emergency', 'duty:emergency']);
    expect(open).toContain(k.sent.find((s) => s.data.signalKind === 'emergency')!.data.taskId);
  });
});
