// Повтор запроса с прежним ключом: сохранённый ответ не раскрывает того, чего человек уже не видит. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
let other: string;
const ADDRESS = 'Скрытая, 7';
const WORDS = 'Пахнет газом, спросить Клёнову';

async function send(who: string, path: string, key: string, payload: object = {}) {
  const { token } = (await k.t.api.signIn(who)).body;
  const r = await k.t.api.app.inject({ method: 'POST', url: path, headers: { authorization: `Bearer ${token}`, 'idempotency-key': key }, payload });
  return { status: r.statusCode, body: r.json(), text: r.body };
}
const stored = async (key: string) => JSON.stringify((await k.sql('select response from core.operation_keys where org_id = $1 and key = $2', [k.orgId, key])).rows[0].response);
const SECRET = /Скрытая|Клёнов/;

beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест повторов');
  for (const who of ['worker', 'master', 'chief'] as const) await k.person(who, [who], who);
  await k.person('duty', ['dispatcher']);
  other = (await k.call('admin', 'POST', '/services', { title: 'Соседняя служба', deliveryMode: 'manual' })).body.id;
}, 60_000);
afterAll(async () => k?.close());

describe.skipIf(!url)('повтор не раскрывает чужого', () => {
  it('сигнал приняли, заявка ушла в другую службу: адреса и слов нет ни в копии, ни в повторе', async () => {
    const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Дверь', description: WORDS, address: { text: ADDRESS } })).body;
    await k.run();
    const signal = (await k.card(id)).id;
    const accept = () => send('master', `/signals/${signal}/accept`, 'replies-accept-01');
    const first = await accept();
    expect(first).toMatchObject({ status: 200, body: { addressText: ADDRESS } });
    expect(await stored('replies-accept-01')).not.toMatch(SECRET);
    // Пока заявка видна, повтор отдаёт карточку целиком.
    expect((await accept()).body).toMatchObject({ id: signal, addressText: ADDRESS, state: 'accepted' });
    expect((await k.call('duty', 'POST', `/tasks/${id}/transfer`, { serviceId: other, reason: 'Учебная' })).status).toBe(200);
    expect((await k.call('master', 'GET', `/tasks/${id}`)).status).toBe(404);
    await k.run();
    const again = await accept();
    expect(again).toMatchObject({ status: 200, body: { id: signal, addressText: null } });
    expect(again.text).not.toMatch(SECRET);
  });

  it('ожидание: кто заявку видит, получает нынешнее; копия — без пояснения и имени', async () => {
    const { id } = (await k.call('duty', 'POST', '/tasks', { workTypeId: k.ids.wt2, title: 'Дверь', address: { text: ADDRESS } })).body;
    expect((await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker })).status).toBe(200);
    const until = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const wait = () => send('worker', `/tasks/${id}/wait`, 'replies-wait-0001', { reason: 'resident', until, note: 'Просила Клёнова' });
    expect((await wait()).body.wait).toMatchObject({ note: 'Просила Клёнова' });
    expect(await stored('replies-wait-0001')).not.toMatch(SECRET);
    expect((await wait()).body.wait).toMatchObject({ note: 'Просила Клёнова', until });
    expect((await k.call('worker', 'DELETE', `/tasks/${id}/wait`)).status).toBe(200);
    expect((await wait()).body.wait).toBeNull();
  });
});
