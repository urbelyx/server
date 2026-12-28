// Житель пишет «опять пахнет» к закрытой заявке: дополнением и в отзыве. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест 4-Б');
  await k.person('duty', ['dispatcher']);
  await k.person('chief', ['chief'], 'chief');
  await k.person('worker', ['worker'], 'worker');
  await k.shift('duty', -60, 600);
  bot = (await issueAgentKey(k.t.appPool, k.orgId, 'бот', 'messenger')).token;
  await send({ kind: 'started' });
});
afterAll(async () => k?.close());

let bot = '';
let n = 0;
let houses = 10;
const house = async () => {
  const text = `ул. Выдуманная, ${++houses}`;
  const id = (await k.sql(`insert into core.houses (org_id, address) values ($1, $2) returning id`, [k.orgId, { text }])).rows[0].id as string;
  return { houseId: id, text };
};
const call = async (text: string, wt: string | null = k.ids.wt!, houseId?: string) => k.phoneCall(text, wt, houseId ?? (await house()).houseId);
const send = async (extra: object) => {
  const e = { eventId: `dg${++n}`, channel: 'max', kind: 'message', chat: { id: 'dg-1', kind: 'dialog' }, sender: { id: 'dg-u', name: 'Тест Житель' }, sentAt: new Date().toISOString(), ...extra };
  expect((await k.t.api.raw('POST', '/channel/events', e, bot)).status).toBeLessThan(300);
};
const say = async (text: string) => {
  await send({ text });
  await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
  await k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
};
const link = async (task: string) => {
  await k.sql(`delete from channel.task_links where org_id = $1`, [k.orgId]);
  const r = (await k.sql(`select id from channel.residents where org_id = $1`, [k.orgId])).rows[0].id;
  await k.sql(`insert into channel.task_links (org_id, task_id, channel, chat_id, resident_id, number) values ($1, $2, 'max', 'dg-1', $3, 1)`, [k.orgId, task, r]);
};

describe.skipIf(!url)('4: «опять пахнет» к закрытой заявке', () => {
  it('[4-B1] газ закрыли, житель к той же заявке: «опять пахнет»', async () => {
    const at = await house();
    const old = await call('Пахнет газом', k.ids.wt, at.houseId);
    await k.sql(`update core.tasks set address = address || jsonb_build_object('text', $2::text, 'premise', '7') where id = $1`, [old, at.text]);
    await link(old); await k.run();
    await send({ kind: 'button', button: 'add:1' });
    await k.end(old);
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [old]);
    await say('опять пахнет');
    const { rows } = await k.sql(`select task_id from channel.task_links where org_id = $1 and task_id <> $2`, [k.orgId, old]);
    expect(rows).toHaveLength(1);
  });
  it('[4-B2] оценил закрытую и написал «опять пахнет»', async () => {
    const at = await house();
    const old = await call('Пахнет газом', k.ids.wt, at.houseId);
    await k.sql(`update core.tasks set address = address || jsonb_build_object('text', $2::text, 'premise', '7') where id = $1`, [old, at.text]);
    await link(old); await k.run(); await k.end(old);
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [old]);
    await send({ kind: 'button', button: 'rate:1:2' });
    await say('опять пахнет');
    const { rows } = await k.sql(`select task_id from channel.task_links where org_id = $1 and task_id <> $2`, [k.orgId, old]);
    expect(rows).toHaveLength(1);
  });
});

describe.skipIf(!url)('слова о прежней опасности без ответа на вопрос', () => {
  it.each([['[4-B3] «Дополнить» нажали у уже закрытой', true], ['[4-B4] без кнопок', false]])('%s: «опять пахнет» — новая заявка с живым сигналом', async (_name, button) => {
    const at = await house();
    const old = await call('Пахнет газом', k.ids.wt, at.houseId);
    await k.sql(`update core.tasks set address = address || jsonb_build_object('text', $2::text, 'premise', '7') where id = $1`, [old, at.text]);
    await link(old); await k.run(); await k.end(old);
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [old]);
    if (button) await send({ kind: 'button', button: 'add:1' });
    await say('опять пахнет');
    await k.run();
    const { rows } = await k.sql(`select t.id, t.description, t.house_id from channel.task_links l join core.tasks t on t.id = l.task_id where l.org_id = $1 and t.id <> $2`, [k.orgId, old]);
    expect(rows).toMatchObject([{ house_id: at.houseId, description: expect.stringContaining('К заявке №1: опять пахнет') }]);
    expect((await k.signal('emergency', rows[0].id))?.ended_at).toBeNull();
  });
  it('[4-B4] заявка о газе завершена больше месяца назад: «опять пахнет» — обычный приём, бот спросит адрес', async () => {
    const old = await call('Пахнет газом');
    await link(old); await k.run(); await k.end(old);
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() - interval '40 days', updated_at = now() - interval '40 days' where id = $1`, [old]);
    await say('опять пахнет');
    const { rows } = await k.sql(`select state->>'step' as step, state->'draft'->>'problem' as problem from channel.dialogs where org_id = $1`, [k.orgId]);
    expect(rows).toEqual([{ step: 'address', problem: 'опять пахнет' }]);
    await send({ kind: 'button', button: 'drop' });
  });
  it('[4-B4] заявка о газе ещё в работе, жителя не спрашивали: «запах ещё чувствуется» — в неё же, по старой карточке не закончить', async () => {
    const old = await call('Пахнет газом');
    await link(old); await k.run();
    const seen = await k.card(old);
    await say('запах ещё чувствуется');
    const res = await k.call('duty', 'POST', `/signals/${seen.id}/resolve`, { dangersVersion: seen.dangersVersion, basis: 'Проверили на месте' });
    expect([res.status, res.body.code]).toEqual([409, 'new_danger']);
  });
});

describe.skipIf(!url)('опасность из другой заявки жителя', () => {
  it('[4-B5] газ был в отменённой заявке, а сотрудник спросил по другой: «запах ещё чувствуется» — ответ в ней, и тревога о газе', async () => {
    const gas = await call('Пахнет газом');
    await link(gas); await k.run(); await k.end(gas);
    expect((await k.call('duty', 'POST', `/tasks/${gas}/cancel`, { reason: 'Проверили' })).status).toBe(200);
    const other = await call('Течёт кран');
    await k.sql(`insert into channel.task_links (org_id, task_id, channel, chat_id, resident_id, number)
      select org_id, $2, channel, chat_id, resident_id, 2 from channel.task_links where task_id = $1`, [gas, other]);
    await k.call('admin', 'PATCH', '/settings', { residentReplies: true });
    expect((await k.call('duty', 'POST', `/tasks/${other}/resident-reply`, { text: 'Когда вас застать?' })).status).toBe(202);
    await say('запах ещё чувствуется');
    expect((await k.sql(`select text from channel.task_messages where task_id = $1 and side = 'resident'`, [other])).rows).toEqual([{ text: 'запах ещё чувствуется' }]);
    await k.run();
    expect((await k.card(other)).dangers.map((d: { kind: string }) => d.kind)).toEqual(['gas']);
  });
});
