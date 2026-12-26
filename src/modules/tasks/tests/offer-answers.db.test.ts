// Ответ на предложение: относится к конкретному предложению, условия проверяются заново. Замечания ревью 5 и 6. Данные выдуманные.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from '../../../testing/dispatch-kit.ts';

const k = new Kit(['w1', 'w2', 'w3']);
const H = 3_600_000;
const iso = (h: number) => new Date(Date.now() + h * H).toISOString();
const revoke = (who: string, specialties: string[] = []) => k.call('admin', 'PUT', `/people/${k.ids[who]}/specialties`, { specialties });
const offline = (who: string, availability: string) => k.call('chief', 'PUT', `/people/${k.ids[who]}/availability`, { availability });
const endShift = (who: string) =>
  k.t.admin.query(`update core.duty_shifts set ends_at = now() - interval '1 minute' where person_id = $1`, [k.ids[who]]);
const mine = async (who: string) => (await k.call(who, 'GET', '/me/offers')).body.items as { id: string; taskId: string }[];
const statusOf = async (who: string, id: string) => (await k.offers(id)).filter((o) => o.personId === k.ids[who]).map((o) => o.status);

beforeAll(async () => (url ? k.start('Тест ответы') : undefined), 60_000);
beforeAll(async () => {
  if (url) for (const w of k.names) await k.shift(w, -1, 10);
});
afterEach(async () => {
  if (!url) return;
  await k.clear();
  for (const w of k.names) await revoke(w, ['plumber']).then(() => offline(w, 'available'));
  await k.t.admin.query(`delete from core.absences where org_id = $1`, [k.orgId]);
  await k.t.admin.query(`update core.duty_shifts set ends_at = now() + interval '10 hours' where org_id = $1`, [k.orgId]);
});
afterAll(async () => k.t?.close());

/** Заявку исправили, подбор начат заново; тот же человек получил новое предложение. */
async function again() {
  await offline('w3', 'offline');
  const x = await k.task();
  const old = (await mine('w1'))[0]!.id;
  await k.call('disp', 'PATCH', `/tasks/${x.id}`, { address: { text: 'ул. Новая, 7' } });
  await k.run();
  const now = (await mine('w1'))[0]!.id;
  expect(now).not.toBe(old);
  return { id: x.id as string, old, now };
}

describe.skipIf(!url)('ответ на прежнее предложение', () => {
  it('старое «принять» и старый отказ новому подбору не засчитываются; новое предложение живо', async () => {
    const { id, old, now } = await again();
    expect(await k.accept('w1', id, old)).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
    expect(await k.decline('w1', id, 'busy', old)).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
    expect(await statusOf('w1', id)).toEqual(['offered']);
    expect(await k.accept('w1', id, now)).toMatchObject({ status: 200, body: { assigneeId: k.ids.w1 } });
  });

  it('чужое предложение и предложение другой заявки — «не найдено»; без номера — 400', async () => {
    const x = await k.task();
    const y = await k.task();
    const [a, b] = await k.pending(x.id);
    expect((await k.accept(a!, x.id, await k.offerId(b!, x.id))).status).toBe(404);
    expect((await k.accept(a!, y.id, await k.offerId(a!, x.id))).status).toBe(404);
    expect((await k.call(a!, 'POST', `/tasks/${x.id}/offer/accept`)).status).toBe(400);
  });

  it('правка и принятие одновременно — либо взял до правки, либо отказ; наполовину не бывает', async () => {
    for (let i = 0; i < 5; i++) {
      const x = await k.task();
      const [a] = await k.pending(x.id);
      const [res] = await Promise.all([k.accept(a!, x.id), k.call('disp', 'PATCH', `/tasks/${x.id}`, { address: { text: `ул. Гонка, ${i}` } })]);
      const after = await k.get(x.id);
      if (res.status === 200) expect(after).toMatchObject({ status: 'assigned', assigneeId: k.ids[a!], dispatch: null });
      else {
        expect(res).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
        expect(after).toMatchObject({ status: 'new', assigneeId: null, dispatch: { state: 'queued' } });
      }
    }
  });

});

describe.skipIf(!url)('повтор операции', () => {
  it('принятие с тем же ключом — 200, даже если подбор с тех пор закрыт', async () => {
    const x = await k.task();
    const [a] = await k.pending(x.id);
    const offerId = await k.offerId(a!, x.id);
    const token = (k.t.api as unknown as { tokens: Map<string, string> }).tokens.get(a!);
    const send = () => k.t.api.app.inject({
      method: 'POST', url: `/tasks/${x.id}/offer/accept`, payload: { offerId }, headers: { authorization: `Bearer ${token}`, 'idempotency-key': `accept-${x.id}` } });
    const [first, second] = [await send(), await send()];
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(second.json()).toMatchObject({ assigneeId: k.ids[a!], address: { premise: 'кв. 5' } });
    // Заявку передали другому: повтор остаётся успешным, но данных жителя в нём уже нет — ни в ответе, ни в базе.
    await k.call('chief', 'POST', `/tasks/${x.id}/assign`, { assigneeId: k.ids[k.names.find((n) => n !== a)!] });
    const third = await send();
    expect(third.statusCode).toBe(200);
    expect(third.body).not.toMatch(/кв\. 5|ул\. Тест/);
    const { rows } = await k.t.admin.query(`select response::text as r from core.operation_keys where key = $1`, [`accept-${x.id}`]);
    expect(rows[0].r).not.toMatch(/кв\. 5|ул\. Тест/);
  });
});

describe.skipIf(!url)('условия изменились после предложения', () => {
  const cases: [string, string, (who: string) => Promise<unknown>][] = [
    ['специальность отозвали', 'not_qualified', (w) => revoke(w, ['electrician'])],
    ['смена кончилась', 'off_shift', endShift],
    ['начался больничный', 'unavailable', (w) => k.call('admin', 'POST', '/absences', { personId: k.ids[w], kind: 'sick', startsAt: iso(-1), endsAt: iso(24) })],
    ['«не на связи»', 'unavailable', (w) => offline(w, 'offline')],
  ];
  it.each(cases)('%s — принять нельзя, предложение отозвано, заявка у следующего', async (_name, code, change) => {
    const x = await k.task();
    const [a, b] = await k.pending(x.id);
    const third = k.names.find((n) => n !== a && n !== b)!;
    await change(a!);
    expect(await mine(a!)).toEqual([]);
    expect(await k.accept(a!, x.id)).toMatchObject({ status: 409, body: { code } });
    expect(await statusOf(a!, x.id)).toEqual(['withdrawn']);
    expect(await k.pending(x.id)).toEqual([b, third].sort());
    expect((await k.get(x.id)).assigneeId).toBeNull();
  });

  it('ушёл из службы — not_in_service', async () => {
    const x = await k.task();
    const [a] = await k.pending(x.id);
    await k.t.admin.query(`update core.service_members set position = 'master' where person_id = $1`, [k.ids[a!]]);
    expect(await k.accept(a!, x.id)).toMatchObject({ status: 409, body: { code: 'not_in_service' } });
    await k.t.admin.query(`update core.service_members set position = 'worker' where person_id = $1`, [k.ids[a!]]);
  });

  it('никто не отвечал — отзыв делает фоновая проверка; когда взять некому, подбор начинается заново', async () => {
    const x = await k.task();
    const [a] = await k.pending(x.id);
    await revoke(a!, ['electrician']);
    await k.run();
    expect(await k.pending(x.id)).not.toContain(a);
    expect(await k.pending(x.id)).toHaveLength(2);
    for (const w of k.names) await endShift(w);
    await k.run();
    expect(await k.get(x.id)).toMatchObject({ dispatch: { state: 'manual', reason: 'no_schedule', pending: 0 } });
    expect(await k.alerts(x.id)).toEqual(['no_schedule']);
  });

  it('отзыв специальности и принятие одновременно — без ошибок и без двух исполнителей', async () => {
    for (let i = 0; i < 4; i++) {
      const x = await k.task();
      const [a] = await k.pending(x.id);
      const [res] = await Promise.all([k.accept(a!, x.id), revoke(a!, ['electrician']), k.run()]);
      expect([200, 409]).toContain(res.status);
      expect((await k.get(x.id)).assigneeId).toBe(res.status === 200 ? k.ids[a!] : null);
      await revoke(a!, ['plumber']);
    }
  });
});

describe.skipIf(!url)('опасность, добавленная правкой', () => {
  it('подбор остановлен, предложения отозваны, принять старое нельзя', async () => {
    const x = await k.task();
    const [a] = await k.pending(x.id);
    await k.call('disp', 'PATCH', `/tasks/${x.id}`, { description: 'Сильный запах газа' });
    expect(await k.get(x.id)).toMatchObject({ hazard: 'gas', dispatch: null });
    expect(await k.pending(x.id)).toEqual([]);
    expect(await k.accept(a!, x.id)).toMatchObject({ status: 409, body: { code: 'offer_closed' } });
    await k.run(30);
    expect(await k.pending(x.id)).toEqual([]);
  });

  it('вместе с новым адресом, видом работ и передачей — подбор заново не начинается', async () => {
    const gas = await k.work({ code: 'gas', title: 'Запах газа', specialties: ['plumber'] });
    const x = await k.task();
    await k.call('disp', 'PATCH', `/tasks/${x.id}`, { address: { text: 'ул. Опасная, 1' }, description: 'Пахнет газом, запах газа' });
    const y = await k.task();
    await k.call('disp', 'POST', `/tasks/${y.id}/classify`, { workTypeId: gas });
    const z = await k.task();
    await k.call('disp', 'POST', `/tasks/${z.id}/transfer`, { serviceId: k.ids.svc, workTypeId: gas, reason: 'газ' });
    await k.run(1);
    for (const t of [x, y, z]) expect(await k.get(t.id)).toMatchObject({ hazard: 'gas', dispatch: null, assigneeId: null });
  });

  it('отметка об аварии пришла другим путём — предложения отзывает ближайшая проверка, взять после подбора можно', async () => {
    const x = await k.task();
    await k.run(10.1);
    await k.t.admin.query(`update core.tasks set hazard = 'gas' where id = $1`, [x.id]);
    expect(await mine('w1')).toEqual([]);
    await k.run();
    expect(await k.get(x.id)).toMatchObject({ dispatch: null });
    expect(await k.pending(x.id)).toEqual([]);
  });
});
