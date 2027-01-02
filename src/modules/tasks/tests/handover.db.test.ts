// Передача задачи между службами с подтверждением (решения владельца 23.12). Данные выдуманные.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { formerEmergency } from '../../../testing/former.ts';
import { runPushFor, type Sender } from '../../push/index.ts';
import { runSignalsFor } from '../../signals/index.ts';
import { runDispatch, runHandovers } from '../index.ts';

let t: TestDb;
let orgId = '';
const ids: Record<string, string> = {};
const call = (who: string, method: string, path: string, body?: unknown) => t.api.call(who, method, path, body);
const sent: { token: string; data: Record<string, string> }[] = [];
const sender: Sender = { send: async (m) => (sent.push(m), { ok: true }) };
const quiet = { warn: () => undefined };
/** Всё, что ушло на телефоны: разовые события и сигналы. */
const push = async () => { sent.length = 0; await runPushFor(t.appPool, orgId, sender, quiet); await runSignalsFor(t.appPool, orgId, sender, quiet); return sent.filter((s) => s.token.startsWith('ho.')).map((s) => `${s.token.slice(3).split('-')[0]}:${s.data.type}`); };
const reason = 'Кабель, это электрики';

async function person(name: string, roles: string[], memberships: object[]) {
  ids[name] = (await call('admin', 'POST', '/people', { name: `Тест ${name}`, roles, memberships })).body.id;
  await t.api.enroll('admin', ids[name], name);
  await call(name, 'PUT', '/me/device', { provider: 'fcm', token: `ho.${name}-token-aaaaaaaaaaaaaaaaaaaa` });
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест передача');
  for (const k of ['a', 'b', 'c', 'empty']) {
    ids[k] = (await call('admin', 'POST', '/services', { title: `Служба ${k}`, deliveryMode: 'manual', isDefault: k === 'a' })).body.id;
  }
  const at = (k: string, position: string) => ({ serviceId: ids[k], position });
  ids.wt = (await call('admin', 'POST', '/work-types', { code: 'a', title: 'Течь', dueMinutes: 600, serviceId: ids.a })).body.id;
  ids.wtb = (await call('admin', 'POST', '/work-types', { code: 'b', title: 'Свет', dueMinutes: 60, serviceId: ids.b })).body.id;
  await person('dispatcher', ['dispatcher'], []);
  await person('director', ['director'], []);
  await person('chiefa', ['chief'], [at('a', 'chief')]);
  await person('mastera', ['master'], [at('a', 'master')]);
  await person('workera', ['worker'], [at('a', 'worker')]);
  await person('chiefb', ['chief'], [at('b', 'chief')]);
  await person('seniorb', ['worker'], [at('b', 'worker')]);
  await person('chiefc', ['chief'], [at('c', 'chief')]);
  await person('chiefab', ['chief'], [at('a', 'chief'), at('b', 'chief')]);
  const { signalRules } = (await call('admin', 'GET', '/settings')).body;
  await call('admin', 'PATCH', '/settings', { signalRules: { ...signalRules, workHours: { ...signalRules.workHours, mode: 'always' } } });
  await call('admin', 'PUT', `/people/${ids.chiefab}/availability`, { availability: 'offline' });
});
afterAll(async () => {
  // Соседние проверки в той же базе видят рассылку всех организаций: наших телефонов после себя не оставляем.
  await t?.admin.query(`delete from core.push_devices where token like 'ho.%'`);
  await t?.close();
});

const create = async (text = 'ул. Выдуманная, 1') =>
  (await call('dispatcher', 'POST', '/tasks', { workTypeId: ids.wt, title: 'Течь', address: { text }, description: 'Звонить +7 (000) 123-45-67, кв. 12', applicantPhone: '+70000001234' })).body;
const ask = (who: string, id: string, to = 'b', extra = {}) => call(who, 'POST', `/tasks/${id}/handovers`, { serviceId: ids[to], reason, ...extra });
const answer = (who: string, id: string, step: string, body?: object) => call(who, 'POST', `/handovers/${id}/${step}`, body);
const task = async (id: string) => (await call('dispatcher', 'GET', `/tasks/${id}`)).body;
const history = async (id: string) => (await call('dispatcher', 'GET', `/tasks/${id}/history`)).body.items as { action: string; reason: string | null; serviceName: string }[];
const signals = async (id: string) => (await t.admin.query(`select kind from core.signals where subject_id = $1 and ended_at is null`, [id])).rows.map((r) => r.kind);
const expire = (id: string) => t.admin.query(`update core.task_handovers set respond_by = now() - interval '1 minute' where id = $1`, [id]);

describe.skipIf(!url)('просьба и согласие', () => {
  it('до ответа всё у прежней службы; после согласия — новая служба, срок прежний, исполнителю сообщили', async () => {
    const x = await create();
    await call('dispatcher', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.workera });
    await call('workera', 'POST', `/tasks/${x.id}/start`);
    await push();
    const h = await ask('chiefa', x.id);
    expect(h).toMatchObject({ status: 201, body: { state: 'waiting', cause: null, reason, canAnswer: false, canWithdraw: true, canSettle: false } });
    expect(Date.parse(h.body.respondBy) - Date.parse(h.body.requestedAt)).toBeGreaterThan(29 * 60_000);
    expect(await push()).toEqual(['chiefb:transfer_request']);
    expect(await push()).toEqual([]);
    expect(await task(x.id)).toMatchObject({ serviceId: ids.a, assigneeId: ids.workera, status: 'in_progress', dueAt: x.dueAt, handover: { id: h.body.id, state: 'waiting', toServiceName: 'Служба b' } });
    // Принимающая видит адрес и текст без телефона; саму задачу — ещё нет.
    const inbox = (await call('chiefb', 'GET', '/handovers')).body;
    expect(inbox.counts).toEqual({ incoming: 1, outgoing: 0, disputes: 0 });
    expect(inbox.items[0]).toMatchObject({ canAnswer: true, task: { number: x.number, address: { text: 'ул. Выдуманная, 1' }, description: 'Звонить [телефон скрыт], кв. 12' } });
    expect(JSON.stringify(inbox)).not.toMatch(/70000001234|123-45-67/);
    expect((await call('chiefb', 'GET', `/tasks/${x.id}`)).status).toBe(404);
    expect(await answer('chiefb', h.body.id, 'accept')).toMatchObject({ status: 200, body: { state: 'accepted', answeredByName: 'Тест chiefb' } });
    expect(await task(x.id)).toMatchObject({ serviceId: ids.b, assigneeId: null, status: 'new', dueAt: x.dueAt, handover: null });
    expect(await push()).toContain('workera:handover_moved');
    expect(await signals(h.body.id)).toEqual([]);
    const late = await call('workera', 'POST', `/tasks/${x.id}/notes`, { text: 'Перекрыл стояк до передачи' });
    expect(late).toMatchObject({ status: 201, body: { kind: 'progress' } });
    expect((await call('mastera', 'POST', `/tasks/${x.id}/notes`, { text: 'Я тоже' })).status).toBe(404);
    expect((await call('workera', 'POST', `/tasks/${x.id}/complete`, { note: 'x' })).body.code).toBe('task_transferred');
    expect((await history(x.id)).map((i) => [i.action, i.reason])).toEqual(
      [['created', null], ['assign', null], ['start', null], ['handover_request', reason], ['transfer', null], ['note', null]]);
    expect((await call('chiefa', 'GET', '/handovers?open=false')).body.items[0]).toMatchObject({ id: h.body.id, state: 'accepted' });
  });
});

describe.skipIf(!url)('кто может', () => {
  it('просить может начальник своей службы или заместитель; мастер, директор и чужие — нет', async () => {
    const x = await create();
    for (const [who, status] of [['mastera', 403], ['director', 403], ['workera', 403], ['chiefb', 404]] as const) expect((await ask(who, x.id)).status).toBe(status);
    const names = (await call('chiefa', 'GET', '/handovers/services')).body.items;
    expect(names.map((s: { title: string }) => s.title)).toEqual(['Служба b', 'Служба c', 'Служба empty']);
    expect(Object.keys(names[0])).toEqual(['id', 'title']);
    expect((await call('mastera', 'GET', '/handovers/services')).status).toBe(403);
    expect((await ask('chiefa', x.id, 'a')).body.code).toBe('same_service');
    expect((await ask('chiefa', x.id, 'b', { reason: '   ' })).status).toBe(400);
    expect((await ask('chiefa', x.id, 'b', { expectedVersion: 99 })).body.code).toBe('stale_version');
    const h = (await ask('chiefa', x.id)).body;
    expect((await ask('chiefa', x.id, 'c')).body.code).toBe('handover_open');
    expect((await answer('chiefa', h.id, 'accept')).status).toBe(403);
    expect((await answer('dispatcher', h.id, 'accept')).status).toBe(403);
    expect((await answer('chiefc', h.id, 'accept')).status).toBe(404);
    expect((await answer('seniorb', h.id, 'accept')).status).toBe(403);
    await person('hr', ['personnel'], []);
    expect((await call('hr', 'POST', `/services/${ids.b}/stand-ins`, { personId: ids.seniorb, kind: 'deputy', reason: 'Отпуск', endsAt: new Date(Date.now() + 86_400_000).toISOString() })).status).toBe(201);
    expect((await answer('seniorb', h.id, 'accept')).status).toBe(200);
    expect((await answer('chiefb', h.id, 'accept')).body.code).toBe('handover_closed');
  });

  it('сразу передаёт только диспетчер: начальник двух служб и смена вида работ — через просьбу', async () => {
    const x = await create();
    expect((await call('chiefab', 'POST', `/tasks/${x.id}/transfer`, { serviceId: ids.b, reason })).body.code).toBe('needs_confirmation');
    expect((await call('chiefab', 'POST', `/tasks/${x.id}/classify`, { workTypeId: ids.wtb })).body.code).toBe('needs_confirmation');
    expect((await call('dispatcher', 'POST', `/tasks/${x.id}/transfer`, { serviceId: ids.b, reason, workTypeId: ids.wtb })).body).toMatchObject({ serviceId: ids.b, dueAt: x.dueAt });
    expect((await call('dispatcher', 'GET', `/handovers?open=false&taskId=${x.id}`)).body.items[0]).toMatchObject({ state: 'settled', cause: 'direct', decisionReason: reason });
  });
});

describe.skipIf(!url)('спор решает диспетчер', () => {
  it('отказ с причиной сразу у диспетчера; решение не подтверждают; вторая просьба — снова к нему', async () => {
    const x = await create();
    const h = (await ask('chiefa', x.id)).body;
    expect((await answer('chiefb', h.id, 'decline', {})).status).toBe(400);
    await push();
    expect((await answer('chiefb', h.id, 'decline', { reason: 'Это труба' })).body).toMatchObject({ state: 'dispute', cause: 'declined', answerReason: 'Это труба' });
    expect(await push()).toEqual(['dispatcher:transfer_dispute']);
    expect(await signals(h.id)).toEqual(['transfer_dispute']);
    expect((await task(x.id)).serviceId).toBe(ids.a);
    expect((await answer('chiefa', h.id, 'withdraw')).body.code).toBe('handover_closed');
    expect((await answer('chiefa', h.id, 'settle', { serviceId: ids.a, reason })).status).toBe(403);
    expect((await call('dispatcher', 'GET', '/handovers')).body.items.find((i: { id: string }) => i.id === h.id)).toMatchObject({ canSettle: true });
    expect((await answer('dispatcher', h.id, 'settle', { serviceId: ids.c, reason: 'Делает служба С' })).body).toMatchObject({ state: 'settled', decidedServiceName: 'Служба c' });
    expect((await task(x.id)).serviceId).toBe(ids.c);
    expect(await signals(h.id)).toEqual([]);
    expect((await ask('chiefc', x.id, 'a')).body).toMatchObject({ state: 'dispute', cause: 'repeat', respondBy: null });
    expect((await history(x.id)).map((i) => [i.action, i.reason]).slice(1)).toEqual([['handover_request', reason], ['handover_decline', 'Это труба'],
      ['transfer', 'Делает служба С'], ['handover_request', reason]]);
  });

  it('нет ответа в срок — диспетчеру; решил оставить — задача не менялась, просившему сообщили', async () => {
    const x = await create();
    await call('dispatcher', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.workera });
    const h = (await ask('chiefa', x.id)).body;
    await runHandovers(t.appPool);
    expect((await task(x.id)).handover.state).toBe('waiting');
    await expire(h.id);
    await Promise.all([runHandovers(t.appPool), runHandovers(t.appPool)]);
    expect((await task(x.id)).handover.state).toBe('dispute');
    expect((await history(x.id)).filter((i) => i.action === 'handover_dispute')).toHaveLength(1);
    expect((await answer('chiefb', h.id, 'accept')).body.code).toBe('handover_closed');
    await push();
    await answer('dispatcher', h.id, 'settle', { serviceId: ids.a, reason: 'Дом ваш' });
    expect(await push()).toEqual(['chiefa:handover_kept']);
    expect(await task(x.id)).toMatchObject({ serviceId: ids.a, assigneeId: ids.workera, status: 'assigned', handover: null });
  });

  it('в службе некому ответить — сразу диспетчеру; его прямая передача закрывает спор', async () => {
    const x = await create();
    const h = (await ask('chiefa', x.id, 'empty')).body;
    expect(h).toMatchObject({ state: 'dispute', cause: 'nobody' });
    await call('dispatcher', 'POST', `/tasks/${x.id}/transfer`, { serviceId: ids.b, reason: 'Ваша работа' });
    const all = (await call('dispatcher', 'GET', `/handovers?open=false&taskId=${x.id}`)).body.items;
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ id: h.id, state: 'settled', decidedServiceName: 'Служба b' });
  });
});

describe.skipIf(!url)('возможная авария', () => {
  const emergency = (id: string) => formerEmergency(t, orgId, id);

  it('авария: 10 минут, диспетчер узнаёт сразу, подъём не начинается заново', async () => {
    const x = await create();
    await emergency(x.id);
    await push();
    const alarm = async () => (await t.admin.query(`select id, step, round, service_id from core.signals where kind = 'emergency' and task_id = $1 and ended_at is null`, [x.id])).rows;
    const before = await alarm();
    expect(before).toMatchObject([{ step: 0, service_id: ids.a }]);
    const h = (await ask('chiefa', x.id)).body;
    expect(Date.parse(h.respondBy) - Date.parse(h.requestedAt)).toBeLessThan(11 * 60_000);
    expect((await push()).sort()).toEqual(['chiefb:transfer_request', 'dispatcher:handover_emergency', 'seniorb:transfer_request']);
    await answer('chiefb', h.id, 'accept');
    expect(await task(x.id)).toMatchObject({ serviceId: ids.b, escalationLevel: 2 });
    expect(new Date((await task(x.id)).escalatedAt).toISOString()).toBe(new Date('2026-01-01').toISOString());
    // Аварийный сигнал тот же, на той же ступени — только служба новая.
    expect((await push()).filter((p) => p.endsWith(':emergency'))).toEqual(['seniorb:emergency']);
    expect(await alarm()).toEqual([{ ...before[0], round: before[0].round + 1, service_id: ids.b }]);
  });

  it('стала аварией, пока ждали: диспетчер узнаёт один раз, срок ответа короче', async () => {
    const x = await create();
    const h = (await ask('chiefa', x.id)).body;
    await emergency(x.id);
    await push();
    await runHandovers(t.appPool);
    await runHandovers(t.appPool);
    expect(await push()).toContain('dispatcher:handover_emergency');
    expect((await push()).filter((p) => p.endsWith('handover_emergency'))).toEqual([]);
    expect(Date.parse((await task(x.id)).handover.respondBy)).toBeLessThan(Date.parse(h.respondBy) - 15 * 60_000);
  });
});

describe.skipIf(!url)('подбор исполнителя', () => {
  it('пока не согласились — предложения в прежней службе; согласились — отозваны, подбор начат в новой', async () => {
    await call('admin', 'PATCH', '/settings', { taskOffers: true });
    for (const k of ['a', 'b']) await call('admin', 'PATCH', `/services/${ids[k]}`, { deliveryMode: 'on_duty' });
    await call('admin', 'PATCH', `/work-types/${ids.wt}`, { universal: true });
    for (const [k, who] of [['a', 'workera'], ['b', 'seniorb']] as const) {
      await t.admin.query(`insert into core.duty_shifts (org_id, service_id, person_id, starts_at, ends_at)
        select org_id, id, $2, now() - interval '1 hour', now() + interval '9 hours' from core.services where id = $1`, [ids[k], ids[who]]);
    }
    const offers = async (id: string) => (await t.admin.query(`select person_id, status from core.task_offers where task_id = $1 order by offered_at`, [id])).rows;
    const x = await create();
    await runDispatch(t.appPool);
    expect(await offers(x.id)).toEqual([{ person_id: ids.workera, status: 'offered' }]);
    const h = (await ask('chiefa', x.id)).body;
    expect(await offers(x.id)).toEqual([{ person_id: ids.workera, status: 'offered' }]);
    await push();
    await answer('chiefb', h.id, 'accept');
    await runDispatch(t.appPool, new Date(Date.now() + 1000));
    expect((await offers(x.id)).map((o) => [o.person_id, o.status])).toEqual([[ids.workera, 'withdrawn'], [ids.seniorb, 'offered']]);
    expect(await task(x.id)).toMatchObject({ serviceId: ids.b, status: 'new', dueAt: x.dueAt, dispatch: { state: 'offering' } });
    expect((await push()).filter((p) => /offer/.test(p)).sort()).toEqual(['seniorb:offer', 'workera:offer_closed']);
    await call('admin', 'PATCH', '/settings', { taskOffers: false });
    for (const k of ['a', 'b']) await call('admin', 'PATCH', `/services/${ids[k]}`, { deliveryMode: 'manual' });
  });
});

describe.skipIf(!url)('закрытие и одновременность', () => {
  it('работу сдали раньше ответа — просьба закрыта; отозванную можно подать снова', async () => {
    const x = await create();
    await call('dispatcher', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.workera });
    const first = (await ask('chiefa', x.id)).body;
    expect((await answer('chiefa', first.id, 'withdraw')).body.state).toBe('withdrawn');
    const h = (await ask('chiefa', x.id)).body;
    expect(h.state).toBe('waiting');
    expect((await call('workera', 'POST', `/tasks/${x.id}/complete`, { note: 'Готово' })).body).toMatchObject({ status: 'done', handover: null });
    expect((await answer('chiefb', h.id, 'accept')).body.code).toBe('handover_closed');
    // Просьба закрылась вместе со сдачей, но её можно подать снова: теперь уже о сданной работе.
    expect((await ask('chiefa', x.id)).body).toMatchObject({ state: 'waiting' });
  });

  it('отчёт прежнего исполнителя ждёт решения новой службы; приняли — просьба дальше закрыта вместе с заявкой', async () => {
    const x = await create();
    await call('dispatcher', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.workera });
    await call('dispatcher', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.mastera });
    const now = new Date().toISOString();
    const report = { id: randomUUID(), text: 'Сделал до передачи', photoIds: [], performedAt: now, composedAt: now, sentAt: now };
    expect((await call('workera', 'POST', `/tasks/${x.id}/reports`, report)).body.state).toBe('awaiting_review');
    const reviewAt = async () => (await t.admin.query(`select service_id from core.signals where kind = 'report_review' and subject_id = $1 and ended_at is null`, [report.id])).rows;
    expect(await reviewAt()).toEqual([{ service_id: ids.a }]);
    const h = (await ask('chiefa', x.id)).body;
    await answer('chiefb', h.id, 'accept');
    await push();
    expect(await reviewAt()).toEqual([{ service_id: ids.b }]);
    const again = (await ask('chiefb', x.id, 'c')).body;
    expect(await signals(again.id)).toEqual(['transfer_dispute']);
    expect((await call('chiefb', 'POST', `/task-reports/${report.id}/accept`, {})).status).toBe(200);
    expect(await task(x.id)).toMatchObject({ status: 'closed', handover: null, dispatch: null });
    expect(await signals(again.id)).toEqual([]);
  });
});

describe.skipIf(!url)('одновременность и границы', () => {
  it('одновременно: согласие и сдача работы — проходит одно; две просьбы — остаётся одна', async () => {
    for (let i = 0; i < 5; i++) {
      const x = await create();
      await call('dispatcher', 'POST', `/tasks/${x.id}/assign`, { assigneeId: ids.workera });
      const asks = await Promise.all([ask('chiefa', x.id, 'b'), ask('chiefa', x.id, 'c')]);
      expect(asks.map((r) => r.status).sort()).toEqual([201, 409]);
      const h = asks.find((r) => r.status === 201)!.body;
      const who = h.toServiceId === ids.b ? 'chiefb' : 'chiefc';
      const both = await Promise.all([answer(who, h.id, 'accept'), call('workera', 'POST', `/tasks/${x.id}/complete`, { note: 'x' })]);
      expect(both.filter((r) => r.status === 200)).toHaveLength(1);
      const now = await task(x.id);
      expect([now.status, now.serviceId === ids.a]).toEqual(both[0]!.status === 200 ? ['new', false] : ['done', true]);
    }
  });

  it('настройка срока и чужая организация', async () => {
    expect((await call('admin', 'PATCH', '/settings', { handoverMinutes: 60 })).body).toMatchObject({ handoverMinutes: 60, handoverEmergencyMinutes: 10 });
    const h = (await ask('chiefa', (await create()).id)).body;
    expect(Date.parse(h.respondBy) - Date.parse(h.requestedAt)).toBeGreaterThan(59 * 60_000);
    await seedOrg(t, 'Другая', 'foreign');
    const other = await call('foreign', 'POST', '/people', { name: 'Чужой', roles: ['dispatcher'], memberships: [] });
    await t.api.enroll('foreign', other.body.id, 'fdisp');
    expect((await call('fdisp', 'GET', '/handovers')).body.items).toEqual([]);
    expect((await call('fdisp', 'POST', `/handovers/${h.id}/settle`, { serviceId: ids.a, reason })).status).toBe(404);
  });
});
