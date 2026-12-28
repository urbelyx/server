// Подбор и смены: ожидание начала смены, нет подходящих, существенное изменение, авария, выключение.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';

const k = new Kit(['w1', 'w2', 'w3']);
const noShifts = () => k.t.admin.query(`delete from core.duty_shifts where org_id = $1`, [k.orgId]);
beforeAll(async () => {
  if (!url) return;
  await k.start('Тест смены');
  await k.person('elec', ['worker'], 'worker', ['electrician']);
}, 60_000);
afterEach(async () => {
  if (!url) return;
  await k.clear();
  await noShifts();
  await k.t.admin.query(`delete from core.absences where org_id = $1`, [k.orgId]);
});
afterAll(async () => k.t?.close());

describe.skipIf(!url)('служба не работает', () => {
  it('ждёт ближайшей подходящей смены, минуты — от первого предложения, раздача по сроку', async () => {
    await k.shift('elec', 1, 9);
    for (const w of k.names) await k.shift(w, 3, 11);
    const x = await k.task();
    expect(x).toMatchObject({ needsAttention: false, dispatch: { state: 'waiting_shift', reason: null } });
    expect(Math.round((Date.parse(x.dispatch.waitingUntil) - Date.now()) / 60_000)).toBe(180);
    await k.run(50);
    expect(await k.alerts(x.id)).toEqual([]);
    // Вышел электрик: смена идёт, сантехника на ней нет — сообщаем сразу, но ждём сантехника дальше.
    await k.run(90);
    expect(await k.pending(x.id)).toEqual([]);
    expect(await k.alerts(x.id)).toEqual(['no_candidates']);
    await k.run(181);
    expect(await k.pending(x.id)).toHaveLength(2);
    await k.run(189);
    expect(await k.alerts(x.id)).toEqual(['no_candidates']);
    await k.run(192);
    expect(await k.alerts(x.id)).toEqual(['no_candidates', 'not_accepted']);
    const { rows } = await k.t.admin.query(`select count(*)::int as n from audit.journal where object_id = $1 and action = 'tasks.dispatch_waiting'`, [x.id]);
    expect(rows[0].n).toBe(1);
  });

  it('смену поставили раньше — заявка раздаётся, не дожидаясь прежнего времени', async () => {
    await k.shift('w1', 20, 28);
    const x = await k.task();
    expect(x.dispatch.state).toBe('waiting_shift');
    await k.shift('w2', -1, 8);
    await k.run(2);
    expect(await k.pending(x.id)).toEqual(['w2']);
  });

  it('срок истечёт до смены — диспетчер предупреждён заранее один раз, предложение всё равно будет', async () => {
    await k.shift('w1', 3, 11);
    const wt = await k.work({ code: 'soon', specialties: ['plumber'], dueMinutes: 60 });
    const x = await k.task({ workTypeId: wt });
    expect(x).toMatchObject({ needsAttention: true, attentionReason: 'due_before_shift', dispatch: { state: 'waiting_shift' } });
    await k.run(10);
    expect(await k.alerts(x.id)).toEqual(['due_before_shift']);
    await k.run(181);
    expect(await k.get(x.id)).toMatchObject({ needsAttention: false, attentionReason: null, dispatch: { state: 'offering' } });
  });

  it('графика нет, специальность не указана — сразу человеку, без предложений', async () => {
    expect(await k.task()).toMatchObject({ needsAttention: true, attentionReason: 'no_schedule', dispatch: { state: 'manual' } });
    await k.shift('w1', -1, 9);
    const plain = await k.task({ workTypeId: await k.work({ code: 'plain' }) });
    expect(plain).toMatchObject({ attentionReason: 'no_specialty', dispatch: { state: 'manual', pending: 0 } });
    const any = await k.task({ workTypeId: await k.work({ code: 'any', universal: true }) });
    expect(await k.pending(any.id)).toEqual(['w1']);
    expect((await k.call('chief', 'POST', `/tasks/${plain.id}/assign`, { assigneeId: k.ids.w3 })).body).toMatchObject({ status: 'assigned', dispatch: null });
  });
});

describe.skipIf(!url)('смена идёт', () => {
  it('подходящих нет — сразу людям, а с приходом сантехника заявка предлагается', async () => {
    await k.shift('elec', -1, 9);
    await k.shift('w1', 2, 10);
    const x = await k.task();
    expect(x).toMatchObject({ attentionReason: 'no_candidates', dispatch: { state: 'waiting_shift' } });
    expect(await k.alerts(x.id)).toEqual(['no_candidates']);
    await k.run(121);
    expect(await k.pending(x.id)).toEqual(['w1']);
    expect((await k.get(x.id)).needsAttention).toBe(false);
  });

  it('скоро конец смены, больничный, «не на связи» — не предлагаем', async () => {
    await k.shift('w1', -8, 0.5);
    await k.shift('w2', -1, 8);
    await k.shift('w3', -1, 8);
    await k.call('admin', 'POST', '/absences', {
      personId: k.ids.w2, kind: 'sick', startsAt: new Date(Date.now() - 3_600_000).toISOString(), endsAt: new Date(Date.now() + 86_400_000).toISOString() });
    const x = await k.task();
    expect(await k.pending(x.id)).toEqual(['w3']);
    await k.call('chief', 'PUT', `/people/${k.ids.w3}/availability`, { availability: 'offline' });
    const y = await k.task();
    expect(y.attentionReason).toBe('no_candidates');
    await k.call('chief', 'PUT', `/people/${k.ids.w3}/availability`, { availability: 'available' });
  });
});

describe.skipIf(!url)('подбор прерван', () => {
  it('другой вид работ или дом — предложения отозваны и подбор заново; опечатка в тексте не мешает', async () => {
    for (const w of k.names) await k.shift(w, -1, 9);
    await k.shift('elec', -1, 9);
    const x = await k.task();
    const [a] = await k.pending(x.id);
    await k.decline(a!, x.id);
    const before = await k.pending(x.id);
    const text = x.address.text;
    await k.call('disp', 'PATCH', `/tasks/${x.id}`, { address: { text, premise: 'кв. 7' }, description: 'уточнили' });
    expect(await k.pending(x.id)).toEqual(before);
    await k.call('disp', 'PATCH', `/tasks/${x.id}`, { address: { text: 'ул. Другая, 9' } });
    expect(await k.pending(x.id)).toEqual([]);
    expect(await k.accept(before[0]!, x.id)).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
    await k.run();
    expect(await k.pending(x.id)).toHaveLength(2);
    const wt = await k.work({ code: 'light', title: 'Свет', specialties: ['electrician'] });
    await k.call('disp', 'POST', `/tasks/${x.id}/classify`, { workTypeId: wt });
    await k.run();
    expect(await k.pending(x.id)).toEqual(['elec']);
  });

  it('«возможная авария» — предложения отозваны, заявка в очереди службы без подбора', async () => {
    for (const w of k.names) await k.shift(w, -1, 9);
    const { rows } = await k.t.admin.query(
      `insert into core.houses (org_id, address, active) values ($1, '{"text":"ул. Общая, 1"}', true) returning id`, [k.orgId]);
    const address = { text: 'ул. Общая, 1', houseId: rows[0].id };
    const list = [await k.task({ address }), await k.task({ address })];
    expect((await k.call('w1', 'GET', '/me/offers')).body.items.every((o: { address: string }) => o.address === 'ул. Общая, 1')).toBe(true);
    list.push(await k.task({ address }));
    await k.run(30);
    for (const x of list) {
      expect(await k.pending(x.id)).toEqual([]);
      expect(await k.get(x.id)).toMatchObject({ status: 'new', assigneeId: null, dispatch: null, emergencyGroup: expect.any(String) });
      expect(await k.alerts(x.id)).toEqual([]);
    }
  });

  it('распределение выключили — предложения отозваны, заявка у человека, новые идут по-старому', async () => {
    for (const w of k.names) await k.shift(w, -1, 9);
    const x = await k.task();
    await k.call('admin', 'PATCH', '/settings', { taskOffers: false });
    await k.run();
    expect(await k.get(x.id)).toMatchObject({ attentionReason: 'switched_off', dispatch: { state: 'manual', pending: 0 } });
    expect(await k.task()).toMatchObject({ status: 'assigned', dispatch: null });
    await k.call('admin', 'PATCH', '/settings', { taskOffers: true });
  });
});

describe.skipIf(!url)('настройки и границы', () => {
  it('правила службы и вид работ сохраняются; сигнал раньше расширения и чужая специальность — отказ', async () => {
    const offers = { count: 1, widenMinutes: 3, alertMinutes: 7, minShiftMinutes: 30, maxPending: 2 };
    const s = await k.call('admin', 'POST', '/services', { title: 'Вторая', deliveryMode: 'on_duty', offers });
    expect(s.body.offers).toEqual(offers);
    expect((await k.call('admin', 'PATCH', `/services/${s.body.id}`, { title: 'Вторая служба' })).body.offers).toEqual(offers);
    expect((await k.call('admin', 'PATCH', `/services/${s.body.id}`, { offers: { ...offers, alertMinutes: 3 } })).status).toBe(400);
    expect((await k.call('admin', 'POST', '/work-types', { code: 'bad', title: 'x', dueMinutes: 5, specialties: ['wizard'] })).status).toBe(400);
    expect((await k.call('admin', 'PATCH', `/work-types/${k.ids.wt}`, { complexity: 3 })).body).toMatchObject({ complexity: 3, specialties: ['plumber'], universal: false });
  });

  it('чужая организация предложений не видит', async () => {
    await k.shift('w1', -1, 9);
    await k.task();
    const c = await k.t.appPool.connect();
    try {
      for (const table of ['core.task_offers', 'core.task_dispatch']) {
        expect((await c.query(`select count(*)::int as n from ${table}`)).rows[0].n).toBe(0);
        expect((await k.inOrg((db) => db.query(`select count(*)::int as n from ${table}`))).rows[0].n).toBeGreaterThan(0);
      }
    } finally {
      c.release();
    }
  });

  it('история: кому предложили и кто отказался — видит диспетчер, исполнитель нет', async () => {
    for (const w of k.names) await k.shift(w, -1, 9);
    const x = await k.task();
    const [a, b] = await k.pending(x.id);
    await k.decline(a!, x.id, 'no_parts');
    await k.accept(b!, x.id);
    const actions = async (who: string) => (await k.call(who, 'GET', `/tasks/${x.id}/history`)).body.items as { action: string; people?: string[]; reason?: string }[];
    const seen = await actions('disp');
    expect(seen.map((i) => i.action)).toEqual(expect.arrayContaining(['created', 'offered', 'offer_declined', 'take']));
    expect(seen.find((i) => i.action === 'offer_declined')).toMatchObject({ people: [`Тест ${a}`], reason: 'no_parts' });
    expect((await actions(b!)).map((i) => i.action)).toEqual(['created', 'take']);
  });
});

describe.skipIf(!url)('в заявке на подборе появилась опасность', () => {
  it.each([['описание исправили', 'пахнет газом'], ['вид работ — запах газа', null]])('%s — предложения отозваны сразу, подбора нет', async (_, description) => {
    for (const w of k.names) await k.shift(w, -1, 9);
    const x = await k.task();
    const [a] = await k.pending(x.id);
    if (description) await k.call('disp', 'PATCH', `/tasks/${x.id}`, { description });
    else await k.call('disp', 'POST', `/tasks/${x.id}/classify`, { workTypeId: await k.work({ code: 'gas_smell', title: 'Запах газа' }) });
    expect(await k.pending(x.id)).toEqual([]);
    expect(await k.accept(a!, x.id)).toMatchObject({ status: 409 });
    await k.run();
    expect(await k.get(x.id)).toMatchObject({ status: 'new', hazard: 'gas', dispatch: null });
    expect(await k.pending(x.id)).toEqual([]);
  });
});
