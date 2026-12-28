// Таблица: отклонённое действие со словами об опасности × новое сообщение или повтор × что с опасностью сейчас. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other: string;
let n = 0;
const GAS = 'Пахнет газом на кухне';
const BURST = 'Прорвало трубу, хлещет кипяток';
const NO_SERVICE = '00000000-0000-4000-8000-000000000001';
const NOW = 'сигнал об аварии отправлен';
const BEFORE = 'опасность сняли';

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест таблицы слов');
  for (const who of ['worker', 'master', 'chief'] as const) await k.person(who, [who], who);
  await k.person('duty', ['dispatcher']);
  other = (await k.call('admin', 'POST', '/services', { title: 'Соседняя служба', deliveryMode: 'manual' })).body.id;
}, 60_000);
afterAll(async () => k?.close());

const post = (who: string, id: string, path: string, body: object) => k.call(who, 'POST', `/tasks/${id}/${path}`, body);
async function given(address: object = { text: `Табличная, ${++n}` }): Promise<string> {
  const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Дверь', address })).body;
  expect((await post('chief', id, 'assign', { assigneeId: k.ids.worker })).status).toBe(200);
  return id;
}
async function keyed(who: string, method: 'POST' | 'PATCH', path: string, key: string, payload: object) {
  const { token } = (await k.t.api.signIn(who)).body;
  const r = await k.t.api.app.inject({ method, url: path, headers: { authorization: `Bearer ${token}`, 'idempotency-key': key }, payload });
  return { status: r.statusCode, body: r.json() };
}
/** Виды опасностей, о которых сигнал идёт сейчас, и скольким людям о нём сообщили. */
async function rings(id: string): Promise<{ kinds: string[]; calls: number }> {
  await k.run();
  const calls = k.sent.filter((s) => s.data.taskId === id && s.data.signalKind === 'emergency').length;
  const c = await k.card(id);
  return { kinds: !c || c.state === 'ended' ? [] : c.dangers.map((d: { kind: string }) => d.kind), calls };
}
const clear = async (id: string, kinds?: string[]) => expect((await k.end(id, 'resolve', { kinds })).status).toBe(200);
const written = async (id: string) => (await k.sql('select 1 from core.task_notes where task_id = $1 and text = $2', [id, GAS])).rowCount;

const stale = { expectedVersion: 999 };
const until = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
const ACTIONS: [string, string, 'POST' | 'PATCH', string, object][] = [
  ['отчёт о выполнении', 'worker', 'POST', '/complete', { note: GAS, ...stale }],
  ['запись', 'duty', 'POST', '/notes', { text: GAS }],
  ['ожидание', 'worker', 'POST', '/wait', { reason: 'material', until, note: GAS, ...stale }],
  ['возврат', 'chief', 'POST', '/return', { reason: GAS, ...stale }],
  ['передача', 'duty', 'POST', '/transfer', { serviceId: NO_SERVICE, reason: GAS }],
  ['просьба о передаче', 'chief', 'POST', '/handovers', { serviceId: NO_SERVICE, reason: GAS }],
  ['правка описания', 'duty', 'PATCH', '', { description: GAS, ...stale }],
  ['отмена', 'duty', 'POST', '/cancel', { reason: GAS }],
  ['«Без выезда»', 'duty', 'POST', '/resolve', { kind: 'consultation', note: GAS }],
  ['другая организация', 'duty', 'POST', '/referral', { kind: 'contacts', partnerId: NO_SERVICE, note: GAS }],
];

describe.skipIf(!url).each(ACTIONS)('%s', (_name, who, method, path, body) => {
  const send = (id: string, key: string) => keyed(who, method, `/tasks/${id}${path}`, `${key}-${id}`, body);
  const refused = async (id: string, key: string, heard: boolean) => {
    const r = await send(id, key);
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect([r.body.dangerHeard, r.body.message]).toEqual([heard ? true : undefined, expect.stringContaining(heard ? NOW : BEFORE)]);
  };

  it('новое: опасности не было; повтор при действующей; повтор и новое после снятия', async () => {
    const id = await given();
    await refused(id, 'one', true);
    const first = await rings(id);
    expect(first.kinds).toEqual(['gas']);
    expect(first.calls).toBeGreaterThan(0);
    await refused(id, 'one', true);
    expect([await rings(id), await written(id)]).toEqual([{ kinds: ['gas'], calls: 0 }, 1]);
    // Новое сообщение о том, чем уже занимаются: второй раз всех не будим.
    await refused(id, 'two', true);
    expect(await rings(id)).toEqual({ kinds: ['gas'], calls: 0 });
    await clear(id);
    for (const key of ['one', 'two']) await refused(id, key, false);
    expect(await rings(id)).toEqual({ kinds: [], calls: 0 });
    await refused(id, 'three', true);
    const again = await rings(id);
    expect([again.kinds, again.calls > 0]).toEqual([['gas'], true]);
  });

  it('у заявки держится другая авария', async () => {
    const id = await given();
    expect((await post('worker', id, 'notes', { text: BURST })).status).toBe(201);
    const [burst] = (await rings(id)).kinds;
    await refused(id, 'one', true);
    expect((await rings(id)).kinds).toContain('gas');
    await clear(id, ['gas']);
    await refused(id, 'one', false);
    expect((await rings(id)).kinds).toEqual([burst]);
    await refused(id, 'two', true);
    expect((await rings(id)).kinds.sort()).toEqual([burst, 'gas'].sort());
  });
});

describe.skipIf(!url)('повтор, который прошёл со второго раза', () => {
  it.each([['отчёт', 'worker', 'POST', '/complete', { note: GAS }], ['правка', 'duty', 'PATCH', '', { description: GAS }],
    ['передача', 'duty', 'POST', '/transfer', { reason: GAS }]] as const)('%s: снятую опасность не поднимает', async (_name, who, method, path, words) => {
    const id = await given();
    const send = async (extra: object) => keyed(who, method, `/tasks/${id}${path}`, `late-${id}`, { ...words, ...(path === '/transfer' ? { serviceId: other } : {}), ...extra });
    expect((await send(stale)).body.dangerHeard).toBe(true);
    await rings(id);
    await clear(id);
    const { version } = await k.task(id);
    expect((await send({ expectedVersion: version })).status).toBe(200);
    expect([(await k.task(id)).emergency, (await rings(id)).calls]).toEqual([false, 0]);
  });
});

describe.skipIf(!url)('закрытие с опасностью, о которой уже есть заявка', () => {
  const CLOSE = [['отмена', '/cancel', (t: string) => ({ reason: t })], ['«Без выезда»', '/resolve', (t: string) => ({ kind: 'consultation', note: t })]] as const;
  it.each(CLOSE)('%s: то же место — отказ с номером и без вызова; другая квартира, человек или «стало хуже» — зовём', async (_name, path, body) => {
    const h = await k.home(`ул. Табличная, 1${++n}`);
    const flat = (premise: string) => ({ text: h.text, houseId: h.id, premise });
    const first = await given(flat('5'));
    await post('worker', first, 'notes', { text: GAS });
    await rings(first);
    const id = await given(flat('5'));
    const close = (text: string, key: string, to = id) => keyed('duty', 'POST', `/tasks/${to}${path}`, `${key}-${to}`, body(text));
    const r = await close(GAS, 'dup');
    const { number } = await k.task(first);
    expect([r.status, r.body.dangerHeard]).toEqual([409, undefined]);
    expect(r.body.message).toContain(`уже есть открытая заявка №${number}`);
    expect([(await k.task(id)).emergency, await written(id)]).toEqual([false, 0]);
    expect((await close(`Повтор заявки №${number}`, 'plain')).status).toBe(200);
    for (const [premise, text] of [['9', GAS], ['5', 'В кв. 12 пахнет газом'], ['5', 'Пахнет газом, человек без сознания'], ['5', 'Запах газа усилился']] as const) {
      const next = await given(flat(premise));
      const said = await close(text, 'new', next);
      expect(said.body).toMatchObject({ dangerHeard: true, code: 'emergency_active' });
      expect((await k.task(next)).emergency).toBe(true);
    }
  });
});
