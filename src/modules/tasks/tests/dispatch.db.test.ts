// Предложение заявки исполнителям: два наименее загруженных, первый принял, отказ, расширение, сигнал.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { runEscalation } from '../index.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';
import { visible } from '../../../testing/visible.ts';

const k = new Kit(['w1', 'w2', 'w3', 'w4']);
beforeAll(async () => {
  if (!url) return;
  await k.start('Тест подбор');
  for (const w of k.names) await k.shift(w, -1, 10);
}, 60_000);
afterEach(async () => (url ? k.clear() : undefined));
afterAll(async () => k.t?.close());

describe.skipIf(!url)('предложение и принятие', () => {
  it('двум наименее загруженным; первый принял — у второго исчезло', async () => {
    const busy = await k.task();
    const [a, b] = await k.pending(busy.id);
    await k.accept(a!, busy.id);
    expect(await k.pending(busy.id)).toEqual([]);
    const next = await k.task();
    expect(next).toMatchObject({ status: 'new', assigneeId: null, needsAttention: false, dispatch: { state: 'offering', pending: 2 } });
    expect(await k.pending(next.id)).toHaveLength(2);
    expect(await k.pending(next.id)).not.toContain(a);
    expect((await k.call(b!, 'GET', '/me/offers')).body.items.map((o: { taskId: string }) => o.taskId)).not.toContain(busy.id);
    expect(await k.accept(b!, busy.id)).toMatchObject({ status: 409, body: { code: 'already_taken' } });
    expect(await k.accept(a!, busy.id)).toMatchObject({ status: 200, body: { assigneeId: k.ids[a!], dispatch: null } });
  });

  it('принимают одновременно — заявка у одного', async () => {
    const x = await k.task();
    const people = await k.pending(x.id);
    const res = await Promise.all(people.map((p) => k.accept(p, x.id)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await k.get(x.id)).assigneeId).toBe(k.ids[people[res.findIndex((r) => r.status === 200)]!]);
  });

  it('до принятия нет квартиры и карточки, «взять себе» в обход нельзя', async () => {
    const x = await k.task({ description: 'текст жителя', applicantPhone: '+70000001234' });
    const [a] = await k.pending(x.id);
    const other = k.names.find((n) => n !== a)!;
    const mine = (await k.call(a!, 'GET', '/me/offers')).body.items;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ taskId: x.id, number: x.number, title: 'Течь', address: null, complexity: 2, expired: false });
    expect(visible(mine)).not.toMatch(/кв\. 5|текст жителя|1234/);
    expect((await k.call(a!, 'GET', `/tasks/${x.id}`)).status).toBe(404);
    expect((await k.call(other, 'GET', '/tasks?available=true')).body.items).toEqual([]);
    expect(await k.call(other, 'POST', `/tasks/${x.id}/take`)).toMatchObject({ status: 409, body: { code: 'offers_active' } });
    expect((await k.call(a!, 'GET', `/tasks/${x.id}/offers`)).status).toBe(403);
    expect((await k.accept('chief', x.id)).status).toBeGreaterThanOrEqual(403);
    expect((await k.accept(a!, x.id)).body).toMatchObject({ address: { premise: 'кв. 5' } });
  });
});

describe.skipIf(!url)('отказ и ожидание', () => {
  it('отказ — сразу следующему; отказавшемуся больше не предлагаем; отказались все — сигнал один раз', async () => {
    const x = await k.task();
    const [a, b] = await k.pending(x.id);
    expect((await k.decline(a!, x.id)).body).toEqual({ items: [], open: [], openTotal: 0 });
    const after = await k.pending(x.id);
    expect(after).toHaveLength(2);
    expect(after).toContain(b);
    expect(after).not.toContain(a);
    expect((await k.decline(a!, x.id)).status).toBe(200);
    expect(await k.accept(a!, x.id)).toMatchObject({ status: 409, body: { code: 'offer_declined' } });
    for (let i = 0; i < 3; i++) await k.decline((await k.pending(x.id))[0]!, x.id, 'not_mine');
    expect(await k.get(x.id)).toMatchObject({ needsAttention: true, attentionReason: 'all_declined', dispatch: { state: 'alerted', pending: 0 } });
    await k.run(20);
    expect(await k.alerts(x.id)).toEqual(['all_declined']);
  });

  it('двое отказываются одновременно — следующим по одному предложению, без повторов', async () => {
    const x = await k.task();
    const res = await Promise.all((await k.pending(x.id)).map((p) => k.decline(p, x.id)));
    expect(res.map((r) => r.status)).toEqual([200, 200]);
    expect(await k.pending(x.id)).toHaveLength(2);
    expect(await k.offers(x.id)).toHaveLength(4);
  });

  it('несколько раздатчиков и отказ одновременно — без лишних предложений и взаимной блокировки', async () => {
    const list = [];
    for (let i = 0; i < 4; i++) list.push((await k.task({}, false)).id);
    await Promise.all([k.run(), k.run(), k.run()]);
    for (const id of list) expect(await k.pending(id)).toHaveLength(2);
    const answers = await Promise.all(list.map(async (id) => [(await k.pending(id))[0]!, id] as const));
    const res = await Promise.all([...answers.map(([who, id]) => k.decline(who, id)), k.run(6), k.run(6)]);
    expect(res.slice(0, 4).every((r) => typeof r === 'object' && r.status === 200)).toBe(true);
    await k.run(6);
    for (const id of list) expect((await k.offers(id)).map((o) => o.personId).sort()).toEqual(k.names.map((n) => k.ids[n]).sort());
  });

  it('5 минут — всем остальным, 10 минут — людям; принять можно и после', async () => {
    const x = await k.task();
    await k.run(4);
    expect(await k.pending(x.id)).toHaveLength(2);
    await k.run(5.1);
    expect(await k.pending(x.id)).toEqual(['w1', 'w2', 'w3', 'w4']);
    expect(await k.alerts(x.id)).toEqual([]);
    await k.run(10.1);
    await k.run(30);
    expect(await k.alerts(x.id)).toEqual(['not_accepted']);
    expect(await k.get(x.id)).toMatchObject({ attentionReason: 'not_accepted', dispatch: { state: 'alerted', pending: 4 } });
    expect((await k.accept('w3', x.id)).body).toMatchObject({ status: 'assigned', needsAttention: false, attentionReason: null });
  });
});

describe.skipIf(!url)('повтор и ручное назначение', () => {
  it('повтор с тем же ключом операции не принимает и не отказывается дважды', async () => {
    const x = await k.task();
    const [a] = await k.pending(x.id);
    const token = (k.t.api as unknown as { tokens: Map<string, string> }).tokens.get(a!);
    const offerId = await k.offerId(a!, x.id);
    const send = () => k.t.api.app.inject({
      method: 'POST', url: `/tasks/${x.id}/offer/decline`, payload: { offerId, reason: 'busy' },
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': `decline-${x.id}` } });
    expect([(await send()).statusCode, (await send()).statusCode]).toEqual([200, 200]);
    expect((await k.offers(x.id)).filter((o) => o.status === 'declined')).toHaveLength(1);
  });

  it('начальник назначает вручную — предложения исчезают', async () => {
    const x = await k.task();
    const [a] = await k.pending(x.id);
    expect((await k.call('chief', 'POST', `/tasks/${x.id}/assign`, { assigneeId: k.ids.w4 })).status).toBe(200);
    expect(await k.pending(x.id)).toEqual([]);
    if (a !== 'w4') expect(await k.accept(a!, x.id)).toMatchObject({ status: 409, body: { code: 'already_taken' } });
    const { rows } = await k.t.admin.query(`select count(*)::int as n from audit.journal where object_id = $1 and action = 'tasks.offers_closed'`, [x.id]);
    expect(rows[0].n).toBe(1);
  });
});

describe.skipIf(!url)('загрузка и сложность', () => {
  it('сложная работа весит больше; сложность правят диспетчер и начальник, но не исполнитель', async () => {
    const heavy = await k.task();
    await k.call('chief', 'POST', `/tasks/${heavy.id}/assign`, { assigneeId: k.ids.w1 });
    expect((await k.call('disp', 'PUT', `/tasks/${heavy.id}/complexity`, { complexity: 3 })).body).toMatchObject({ complexity: 3, complexityManual: true });
    expect((await k.call('w1', 'PUT', `/tasks/${heavy.id}/complexity`, { complexity: 1 })).status).toBe(403);
    expect((await k.call('disp', 'PUT', `/tasks/${heavy.id}/complexity`, { complexity: 4 })).status).toBe(400);
    for (const w of ['w2', 'w3', 'w4']) {
      const y = await k.task({}, false);
      await k.call('chief', 'POST', `/tasks/${y.id}/assign`, { assigneeId: k.ids[w] });
      if (w !== 'w4') await k.call('chief', 'PUT', `/tasks/${y.id}/complexity`, { complexity: 1 });
    }
    const x = await k.task();
    expect(await k.pending(x.id)).toEqual(['w2', 'w3']);
    expect((await k.call('chief', 'PUT', `/tasks/${heavy.id}/complexity`, { complexity: null })).body).toMatchObject({ complexity: 2, complexityManual: false });
  });

  it('много заявок сразу: поровну и не больше трёх неотвеченных каждому, срочные первыми', async () => {
    const late: string[] = [];
    for (let i = 0; i < 8; i++) late.push((await k.task({}, false)).id);
    const urgent = (await k.task({ workTypeId: (k.ids.fast ??= await k.work({ code: 'fast', specialties: ['plumber'], dueMinutes: 60 })) }, false)).id;
    await k.run();
    for (const w of k.names) expect((await k.call(w, 'GET', '/me/offers')).body.items).toHaveLength(3);
    expect(await k.pending(urgent)).toHaveLength(2);
    const last = await k.get(late[7]!);
    expect(last.dispatch).toMatchObject({ state: 'queued', pending: 0 });
    // Предложения просрочились — в загрузке их больше нет, очередь дошла до остальных.
    await k.run(11);
    expect(await k.pending(late[7]!)).toHaveLength(2);
  });

  it('подъём «не взяли» молчит, пока идёт подбор, и считается от первого предложения', async () => {
    const x = await k.task();
    await k.t.admin.query(`update core.tasks set created_at = now() - interval '2 hours' where id = $1`, [x.id]);
    await runEscalation(k.t.appPool);
    expect((await k.get(x.id)).escalationLevel).toBe(0);
    await k.run(10.1);
    await runEscalation(k.t.appPool, new Date(Date.now() + 20 * 60_000));
    expect((await k.get(x.id)).escalationLevel).toBe(0);
    await runEscalation(k.t.appPool, new Date(Date.now() + 31 * 60_000));
    expect((await k.get(x.id)).escalationLevel).toBe(1);
  });
});
