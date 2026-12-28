// Действие отклонили, а в словах к нему опасность: слова остаются записью, людей зовут один раз. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other: string;
let n = 0;
const GAS = 'Пахнет газом на кухне';
const HEARD = 'сигнал об аварии отправлен';

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест отклонённых слов');
  for (const who of ['worker', 'master', 'chief'] as const) await k.person(who, [who], who);
  await k.person('duty', ['dispatcher']);
  other = (await k.call('admin', 'POST', '/services', { title: 'Соседняя служба', deliveryMode: 'manual' })).body.id;
  await k.person('away', ['chief'], 'chief', other);
  await k.person('stranger', ['worker'], 'worker', other);
}, 60_000);
afterAll(async () => k?.close());

const post = (who: string, id: string, path: string, body: object) => k.call(who, 'POST', `/tasks/${id}/${path}`, body);
async function given(): Promise<string> {
  const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Дверь', address: { text: `Выдуманная, ${++n}` } })).body;
  expect((await post('chief', id, 'assign', { assigneeId: k.ids.worker })).status).toBe(200);
  return id;
}
const day = (d: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Yekaterinburg' }).format(new Date(Date.now() + d * 86_400_000));
const texts = async (id: string) => (await k.sql('select text from core.task_notes where task_id = $1', [id])).rows.map((r) => r.text);
const called = async (id: string) => { await k.run(); return k.sent.filter((s) => s.data.taskId === id && s.data.signalKind === 'emergency').length; };

async function kept(id: string, r: { status: number; body: { message?: string; dangerHeard?: boolean } }, status: number) {
  expect(r.status).toBe(status);
  expect(r.body.message).toContain(HEARD);
  expect(r.body.dangerHeard).toBe(true);
  expect((await k.task(id)).emergency).toBe(true);
  expect((await texts(id)).filter((t) => t === GAS)).toHaveLength(1);
}

const stale = { expectedVersion: 999 };
describe.skipIf(!url)('отказ в действии слов об опасности не отменяет', () => {
  it.each([
    ['отчёт о выполнении', 'worker', 'complete', { note: GAS, ...stale }, 409],
    ['передача', 'duty', 'transfer', { serviceId: '00000000-0000-4000-8000-000000000001', reason: GAS }, 400],
    ['просьба о передаче', 'chief', 'handovers', { serviceId: '00000000-0000-4000-8000-000000000001', reason: GAS }, 400],
    ['возврат', 'chief', 'return', { reason: GAS }, 409],
    ['ожидание по старой карточке', 'worker', 'wait', { reason: 'material', until: day(2), note: GAS, ...stale }, 409],
    ['запись от того, кому записи не положены', 'duty', 'notes', { text: GAS }, 403],
  ])('%s', async (_name, who, path, body, status) => {
    const id = await given();
    await kept(id, await post(who, id, path, body), status);
    expect((await k.task(id)).status).toBe('assigned');
    expect(await called(id)).toBeGreaterThan(0);
  });

  it('правка описания по старой карточке', async () => {
    const id = await given();
    await kept(id, await k.call('duty', 'PATCH', `/tasks/${id}`, { description: GAS, ...stale }), 409);
  });

  it('ответ на передачу, на которую уже ответили', async () => {
    const id = await given();
    const h = (await post('chief', id, 'handovers', { serviceId: other, reason: 'Учебная' })).body.id;
    expect((await k.call('chief', 'POST', `/handovers/${h}/withdraw`)).status).toBe(200);
    await kept(id, await k.call('away', 'POST', `/handovers/${h}/decline`, { reason: GAS }), 409);
  });

  it('прежний исполнитель сдаёт заявку, которую у него забрали', async () => {
    const id = await given();
    await k.person('second', ['worker'], 'worker');
    expect((await post('chief', id, 'assign', { assigneeId: k.ids.second })).status).toBe(200);
    await kept(id, await post('worker', id, 'complete', { note: GAS }), 404);
  });
});

describe.skipIf(!url)('слова из отказа: повтор, закрытая заявка и чужие', () => {
  it('закрытую заявку продолжает новая, повтор второй не заводит', async () => {
    const id = await given();
    expect((await post('duty', id, 'cancel', { reason: 'Учебная' })).status).toBe(200);
    const send = () => post('worker', id, 'complete', { note: GAS });
    for (const r of [await send(), await send()]) expect(r.body.message).toContain(HEARD);
    const next = (await k.sql("select details->>'continuedAs' as id from audit.journal where object_id = $1 and details ? 'continuedAs'", [id])).rows;
    expect(next).toHaveLength(1);
    expect(await k.task(next[0].id)).toMatchObject({ emergency: true });
    expect(await texts(id)).toEqual([GAS]);
  });

  it('повтор отклонённого запроса второй раз не зовёт', async () => {
    const id = await given();
    const send = () => post('worker', id, 'wait', { reason: 'material', until: day(400), note: GAS });
    // Срок названной опасности не мешает: ожидания нет, слова приняты.
    expect(await send()).toMatchObject({ status: 200, body: { emergency: true, wait: null } });
    expect(await called(id)).toBeGreaterThan(0);
    const { rows: [before] } = await k.sql('select version from core.tasks where id = $1', [id]);
    const done = () => post('worker', id, 'complete', { note: GAS, ...stale });
    expect((await done()).status).toBe(409);
    expect((await done()).status).toBe(409);
    expect(await called(id)).toBe(0);
    expect((await k.sql('select version from core.tasks where id = $1', [id])).rows[0]).toEqual(before);
    expect(await texts(id)).toEqual([GAS]);
  });

  it('без опасности отказ прежний и следов не оставляет; посторонний тревогу не поднимает', async () => {
    const id = await given();
    const plain = await post('worker', id, 'wait', { reason: 'material', until: day(31), note: 'Едет дверь' });
    expect(plain).toMatchObject({ status: 403, body: { code: 'wait_too_long' } });
    expect(plain.body.message).not.toContain(HEARD);
    expect(plain.body).not.toHaveProperty('dangerHeard');
    const alien = await post('stranger', id, 'complete', { note: GAS });
    expect(alien.status).toBe(404);
    expect(alien.body.message).not.toContain(HEARD);
    expect(await k.task(id)).toMatchObject({ emergency: false, wait: null });
    expect(await texts(id)).toEqual([]);
  });

  it('новое описание повторяет известное — это не новая опасность', async () => {
    const id = await given();
    expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { description: GAS })).status).toBe(200);
    await k.run();
    expect((await k.end(id)).status).toBe(200);
    const r = await k.call('duty', 'PATCH', `/tasks/${id}`, { description: `${GAS}. Код двери 5`, ...stale });
    expect(r.body.message).not.toContain(HEARD);
    expect((await k.task(id)).emergency).toBe(false);
  });
});
