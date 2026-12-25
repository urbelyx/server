// Жизнь аварийного сигнала целиком: обязательные сценарии третьего ревью (24.12.2026). Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { url } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { Kit } from './kit.ts';

let k: Kit;
let bot = '';
let n = 0;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест жизнь сигнала');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await send({ kind: 'started' });
});
afterAll(async () => k?.close());

let houses = 400;
const house = async () =>
  (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text: `ул. Выдуманная, ${++houses}` }])).rows[0].id as string;
const call = async (text: string, houseId?: string) => k.phoneCall(text, k.ids.wt!, houseId ?? (await house()));
const card = async (id: string) => (await k.call('duty', 'GET', `/signals?scope=all&taskId=${id}`)).body.items[0];
const get = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;
const edit = async (id: string, description: string) => expect((await k.call('duty', 'PATCH', `/tasks/${id}`, { description })).status).toBe(200);
const post = (who: string, path: string, body: object = {}) => k.call(who, 'POST', path, body);
const resolve = async (id: string) => {
  const c = await card(id);
  expect((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion ?? null, basis: 'Проверили на месте' })).status).toBe(200);
};
const live = async (id: string) => { await k.run(); return (await k.signal('emergency', id))?.ended_at === null; };
const work = async (id: string) => {
  expect((await post('chief', `/tasks/${id}/assign`, { assigneeId: k.ids.worker })).status).toBe(200);
};
const send = async (extra: object) => {
  const e = { eventId: `z${++n}`, channel: 'max', kind: 'message', chat: { id: 'z-1', kind: 'dialog' }, sender: { id: 'z-u', name: 'Тест' }, sentAt: new Date().toISOString(), ...extra };
  expect((await k.t.api.raw('POST', '/channel/events', e, bot)).status).toBeLessThan(300);
};
const write = async (id: string, text: string) => {
  await k.sql(`delete from channel.task_links where org_id = $1`, [k.orgId]);
  const r = (await k.sql(`select id from channel.residents where org_id = $1`, [k.orgId])).rows[0].id;
  await k.sql(`insert into channel.task_links (org_id, task_id, channel, chat_id, resident_id, number) values ($1, $2, 'max', 'z-1', $3, 1)`, [k.orgId, id, r]);
  await send({ kind: 'button', button: 'add:1' });
  await send({ text });
  await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
  await k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
};

describe.skipIf(!url)('A. жизнь сигнала', () => {
  it('[3-A1] житель пишет о той же опасности, пока сигнал живой: старая карточка не закрывает', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    const old = await card(id);
    await write(id, 'Теперь сильно пахнет газом и на втором этаже');
    expect((await post('duty', `/signals/${old.id}/resolve`, { dangersVersion: old.dangersVersion, basis: 'Проверили на месте' })).status).toBe(409);
  });
  it('[3-A2] устранили, диспетчер вписал ту же опасность: новый сигнал, приёмка закрыта', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    await resolve(id);
    await edit(id, 'Пахнет газом. Вечером опять пахнет газом');
    expect(await live(id)).toBe(true);
  });
  it('[3-A3] устранили, поправили запятую или опечатку в другом месте: сигнала нет', async () => {
    const id = await call('Пахнет газом в подъезде, приехать после обеда');
    await k.run();
    await resolve(id);
    await edit(id, 'Пахнет газом, в подъезде. Приехать после обеда');
    expect(await live(id)).toBe(false);
    await edit(id, 'Пахнет газом, в подъезде. Приехать после обеда, код домофона 12');
    expect(await live(id)).toBe(false);
  });
  it('[3-A4] «Не авария», потом новое упоминание того же вида: сигнал', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    const c = await card(id);
    expect((await post('duty', `/signals/${c.id}/dismiss`, { dangersVersion: c.dangersVersion, basis: 'Проверили на месте' })).status).toBe(200);
    await edit(id, 'Пахнет газом. Через час снова сильно пахнет газом в подъезде');
    expect(await live(id)).toBe(true);
  });
  it('[3-A5] группа дома: новая опасность в одной заявке не даёт устранить по старой карточке другой', async () => {
    const h = await house();
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) ids.push(await call('Прорвало трубу, хлещет кипяток', h));
    await k.run();
    const old = (await k.call('duty', 'GET', '/signals?scope=all')).body.items.find((s: { kind: string; taskId: string }) => s.kind === 'emergency' && ids.includes(s.taskId));
    await edit(ids[1]!, 'Прорвало трубу, хлещет кипяток. Стало хуже, хлещет кипяток в подвале');
    expect((await post('duty', `/signals/${old.id}/resolve`, { dangersVersion: old.dangersVersion ?? null, basis: 'Проверили на месте' })).status).toBe(409);
  });
});

describe.skipIf(!url)('B. закрытие заявки и слова исполнителя', () => {
  it('[3-A6] приёмка до первого обхода сигналов: нельзя', async () => {
    const id = await call('Пахнет газом');
    await work(id);
    await post('worker', `/tasks/${id}/complete`);
    expect((await post('chief', `/tasks/${id}/confirm`)).status).toBe(409);
  });
  it('[3-A7] закрыть без выезда при живой аварии нельзя', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    expect((await post('duty', `/tasks/${id}/resolve`, { kind: 'solved_by_phone', note: 'Поговорили' })).status).toBe(409);
    expect(await live(id)).toBe(true);
  });
  it('[3-A7] отменить единственную заявку живой аварии нельзя', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    expect((await post('duty', `/tasks/${id}/cancel`, { reason: 'Ошибка' })).status).toBe(409);
    expect(await live(id)).toBe(true);
  });
  it('[3-A8] опасность в записи исполнителя, тексте «Выполнено», причине возврата: сигнал', async () => {
    const out: Record<string, boolean> = {};
    const a = await call('Капает кран'); await work(a);
    await post('worker', `/tasks/${a}/notes`, { text: 'Сильно пахнет газом на площадке' });
    out.note = await live(a);
    const b = await call('Капает кран'); await work(b);
    await post('worker', `/tasks/${b}/complete`, { note: 'Кран сделал, но в подъезде пахнет газом' });
    out.complete = await live(b);
    const c = await call('Капает кран'); await work(c); await post('worker', `/tasks/${c}/complete`);
    await post('chief', `/tasks/${c}/return`, { reason: 'Жители говорят, пахнет газом, вернитесь' });
    out.return = await live(c);
    expect(out).toEqual({ note: true, complete: true, return: true });
  });
  it('[3-A9] подтвердить аварию по старой карточке и повторить нажатие', async () => {
    const id = await call('Пахнет газом');
    await k.run();
    const c = await card(id);
    const r = [];
    for (let i = 0; i < 2; i += 1) r.push((await post('duty', `/signals/${c.id}/resolve`, { dangersVersion: c.dangersVersion, basis: 'Проверили на месте' })).status);
    expect(r).toEqual([200, 409]);
    expect((await get(id)).status).not.toBe('closed');
  });
});
