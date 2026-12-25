// Житель дописал об опасности к своей заявке: открытой, сданной, закрытой, пока он писал. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { url } from '../../../testing/db.ts';
import { Kit } from './kit.ts';

let k: Kit;
beforeAll(async () => {
  if (!url) return;
  k = await Kit.create('Тест житель об опасности');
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
const emergencies = async (min = 0) => (await k.run(min)).filter((x) => x.endsWith(':emergency'));
const get = async (id: string) => (await k.call('duty', 'GET', `/tasks/${id}`)).body;
const act = async (id: string, what: string) =>
  expect((await k.call('duty', 'POST', `/signals/${(await k.signal('emergency', id)).id}/${what}`)).status).toBe(200);
const BOTH = ['chief:emergency', 'duty:emergency'];
const send = async (extra: object) => {
  const e = { eventId: `dg${++n}`, channel: 'max', kind: 'message', chat: { id: 'dg-1', kind: 'dialog' }, sender: { id: 'dg-u', name: 'Тест Житель' }, sentAt: new Date().toISOString(), ...extra };
  expect((await k.t.api.raw('POST', '/channel/events', e, bot)).status).toBeLessThan(300);
};
const say = async (text: string) => {
  await send({ text });
  await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
  await k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
};
/** Заявка уже связана с жителем; он пишет к ней через кнопку «Дописать». */
const write = async (text: string) => {
  await send({ kind: 'button', button: 'add:1' });
  await say(text);
};
const link = async (task: string) => {
  await k.sql(`delete from channel.task_links where org_id = $1`, [k.orgId]);
  const r = (await k.sql(`select id from channel.residents where org_id = $1`, [k.orgId])).rows[0].id;
  await k.sql(`insert into channel.task_links (org_id, task_id, channel, chat_id, resident_id, number) values ($1, $2, 'max', 'dg-1', $3, 1)`, [k.orgId, task, r]);
};

describe.skipIf(!url)('житель дописал об опасности к своей заявке', () => {
  it('открытая заявка: сигнал; обычные слова — нет; отчёт его не снимает; работа сдана, сигнал принят, а газом пахнет — снова зовёт всех', async () => {
    const id = await call('Капает кран');
    await link(id);
    await k.run();
    await write('Когда вы придёте?');
    expect(await emergencies()).toEqual([]);
    await write('Теперь ещё и сильно пахнет газом');
    expect(await emergencies()).toEqual(BOTH);
    expect(await get(id)).toMatchObject({ hazard: 'gas', originalText: 'Капает кран', description: 'Капает кран' });
    await k.sql(`update core.tasks set status = 'done', done_at = now(), assignee_id = $2 where id = $1`, [id, k.ids.worker]);
    await k.run();
    const first = await k.signal('emergency', id);
    expect(first.ended_at).toBeNull();
    await act(id, 'accept');
    await write('Опять пахнет газом');
    expect(await emergencies()).toEqual(BOTH);
    await k.run(1);
    const second = await k.signal('emergency', id);
    expect(second.ended_at).toBeNull();
    expect(second).toMatchObject({ id: first.id, accepted_by: null });
  });

  it('работу не принять по карточке, открытой до сообщения об опасности; по свежей — после «Авария устранена»', async () => {
    const id = await call('Капает кран');
    await link(id);
    await k.call('chief', 'POST', `/tasks/${id}/assign`, { assigneeId: k.ids.worker });
    expect((await k.call('worker', 'POST', `/tasks/${id}/complete`, {})).status).toBe(200);
    const seen = (await k.call('chief', 'GET', `/tasks/${id}`)).body.version;
    await write('Сильно пахнет газом');
    const old = await k.call('chief', 'POST', `/tasks/${id}/confirm`, { expectedVersion: seen });
    expect([old.status, old.body.code]).toEqual([409, 'stale_version']);
    expect(await emergencies()).toEqual(BOTH);
    const fresh = (await k.call('chief', 'GET', `/tasks/${id}`)).body;
    expect(fresh).toMatchObject({ status: 'done', hazard: 'gas' });
    const accept = () => k.call('chief', 'POST', `/tasks/${id}/confirm`, { expectedVersion: fresh.version });
    expect((await accept()).body.code).toBe('emergency_active');
    expect((await k.end(id)).status).toBe(200);
    expect((await accept()).body.status).toBe('closed');
  });
});

describe.skipIf(!url)('одно сообщение MAX доставили дважды', () => {
  it('[3-D1] событие одно; такой же текст новым сообщением — ещё одно', async () => {
    const named = async (id: string) => (await k.sql(
      `select count(*)::int as n from audit.journal where object_id = $1 and action = 'tasks.resident_message' and details ? 'hazard'`, [id])).rows[0].n;
    const flush = async () => {
      await k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [k.orgId]);
      await k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
    };
    const id = await call('Капает кран');
    await link(id);
    await send({ kind: 'button', button: 'add:1' });
    for (let i = 0; i < 2; i += 1) {
      await send({ eventId: 'same-1', text: 'Пахнет газом' });
      await flush();
    }
    expect(await named(id)).toBe(1);
    const { dangersVersion } = (await k.run()) && (await k.card(id));
    await send({ eventId: 'same-1', text: 'Пахнет газом' });
    await flush();
    expect((await k.card(id)).dangersVersion).toBe(dangersVersion);
    await send({ kind: 'button', button: 'add:1' });
    await send({ eventId: 'same-2', text: 'Пахнет газом' });
    await flush();
    expect(await named(id)).toBe(2);
    expect((await k.card(id)).dangersVersion).not.toBe(dangersVersion);
  });
});

describe.skipIf(!url)('аварию устранили, заявка ещё открыта', () => {
  it('житель снова пишет о том же газе — новый сигнал', async () => {
    const id = await call('Пахнет газом');
    await link(id);
    await k.run();
    expect((await k.end(id)).status).toBe(200);
    expect(await emergencies()).toEqual([]);
    await write('Опять пахнет газом');
    expect(await emergencies()).toEqual(BOTH);
  });
});

describe.skipIf(!url)('заявку закрыли, пока житель писал', () => {
  it('об опасности — новая заявка по тому же адресу и сигнал; дописанное следом — в неё', async () => {
    const at = await house();
    const old = await call('Капает кран', k.ids.wt, at.houseId);
    await k.sql(`update core.tasks set address = address || jsonb_build_object('text', $2::text, 'premise', '7') where id = $1`, [old, at.text]);
    await link(old);
    await k.run();
    await send({ kind: 'button', button: 'add:1' });
    await k.sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [old]);
    await say('Сильно пахнет газом');
    const { rows } = await k.sql(`select task_id from channel.task_links where org_id = $1 and task_id <> $2`, [k.orgId, old]);
    expect(rows).toHaveLength(1);
    const fresh = rows[0].task_id as string;
    expect(await get(fresh)).toMatchObject({ status: 'new', hazard: 'gas', originalText: 'Сильно пахнет газом', address: { houseId: at.houseId, premise: '7' } });
    expect(await emergencies()).toContain('duty:emergency');
    expect((await k.signal('emergency', fresh)).ended_at).toBeNull();
    expect((await get(old)).status).toBe('closed');
    await say('Код домофона 34');
    expect((await k.sql(`select text from channel.task_messages where task_id = $1`, [fresh])).rows).toEqual([{ text: 'Код домофона 34' }]);
  });
});
