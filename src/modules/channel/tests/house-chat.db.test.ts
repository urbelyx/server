// Домовые чаты на настоящей базе: галочка, привязка, обезличенная очередь, одна задача «Создано ИИ», «возможная авария»,
// сбои помощника, гонки. Помощника изображает проверка. Дома и переписка выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { houseChatStep } from '../service/house-chat/jobs.ts';

let t: TestDb;
let orgId: string;
let bot: string;
let ai: string;
let n = 0;
let chat = '';
const houses: string[] = [];
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const event = (over: object) => t.api.raw('POST', '/channel/events', {
  eventId: `hc${++n}`, channel: 'max', kind: 'message', chat: { id: chat, kind: 'group', title: `Чат ${chat}` }, sender: { id: '1', name: 'Тест' },
  sentAt: new Date().toISOString(), ...over }, bot);
const say = (who: string, text: string, over: object = {}) => event({ sender: { id: who, name: `Житель ${who}` }, text, ...over });
const sql = async (q: string, v: unknown[] = []) => (await t.admin.query(q, v)).rows;
const row = async () => (await sql(`select * from channel.house_chats where org_id = $1 and chat_id = $2`, [orgId, chat]))[0];
const queued = async () => (await sql(`select m.text from channel.house_chat_messages m join channel.house_chats c on c.id = m.house_chat_id where c.org_id = $1 and c.chat_id = $2 order by seq`, [orgId, chat])).map((r) => r.text as string);
const due = () => sql(`update channel.house_chats set process_after = now() where org_id = $1 and process_after is not null`, [orgId]);
const take = async () => (await t.api.raw('GET', '/ai/house-batches?wait=0&limit=5', undefined, ai)).body.items as
  { id: string; messages: { n: number; author: string; text: string }[]; topics: { ref: string; status: string; reporters: number }[] }[];
const topic = (ref: string, over: object = {}) => ({ ref, problem: 'no_water', summary: 'Нет холодной воды во всём доме', present: true, resolved: false, hazard: false, zone: 'ours', confidence: 0.9, ...over });
const reply = (id: string, result: object | null) => t.api.raw('POST', `/ai/house-batches/${id}/answer`, result ? { ok: true, result, model: 'test', latencyMs: 900 } : { ok: false, error: 'timeout' }, ai);
/** Пачка: все сообщения — жалобы на одну тему. */
async function complain(ref = 'new1', over: object = {}) {
  await due();
  const [b] = await take();
  return reply(b!.id, { messages: b!.messages.map((m) => ({ n: m.n, kind: 'complaint', topic: ref })), topics: [topic(ref, over)] });
}
const tasks = () => sql(`select * from core.tasks where org_id = $1 and source_external_id like 'max:house-chat:%' order by created_at`, [orgId]);
const step = () => withOrg(t.appPool, orgId, (db) => houseChatStep(db, orgId));
let chatNo = 0;
async function linked(house: number) {
  chat = `-90${++chatNo}`;
  await event({ kind: 'chat_joined' });
  const res = await admin('PUT', `/house-chats/${(await row()).id}`, { houseId: houses[house] });
  expect(res.body).toMatchObject({ state: 'linked', houseId: houses[house] });
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест домовых чатов');
  await sql(`update core.people set roles = '{admin,dispatcher}' where org_id = $1`, [orgId]);
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  ai = (await issueAgentKey(t.appPool, orgId, 'помощник', 'assistant')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await admin('POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'via_master', isDefault: true });
  const items = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ externalId: `h${i}`, address: { text: `ул. Выдуманная, ${i}0`, street: 'Выдуманная', number: `${i}0` }, active: true }));
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items }, agent);
  for (const r of await sql(`select id from core.houses where org_id = $1 order by address->>'text'`, [orgId])) houses.push(r.id);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('домовые чаты', () => {
  it('галочка выключена — событие принято, но ничего не записано и бот молчит', async () => {
    chat = '-1';
    expect((await say('1', 'нет воды')).body).toEqual({ accepted: true, duplicate: false });
    expect(await row()).toBeUndefined();
    expect((await admin('PATCH', '/settings', { houseChats: true })).body).toMatchObject({ houseChats: true, houseChatReporters: 3, houseChatHazardReporters: 2 });
  });

  it('непривязанный чат виден в списке с подсказкой дома, сообщения не хранятся; права', async () => {
    chat = '-2';
    await say('1', 'нет воды', { chat: { id: chat, kind: 'group', title: 'Соседи Выдуманная 20' } });
    expect(await queued()).toEqual([]);
    const list = (await admin('GET', '/house-chats?state=unlinked')).body.items;
    expect(list).toMatchObject([{ title: 'Соседи Выдуманная 20', state: 'unlinked', botPresent: true, suggestedHouse: { id: houses[1] } }]);
    expect((await t.api.raw('GET', '/house-chats', undefined, bot)).status).toBe(403);
    expect((await t.api.raw('GET', '/ai/house-batches', undefined, bot)).status).toBe(403);
    expect((await admin('PUT', `/house-chats/${list[0].id}`, { houseId: list[0].id })).status).toBe(400);
    expect((await admin('PUT', `/house-chats/${list[0].id}`, { houseId: null, hidden: true })).body.state).toBe('hidden');
  });
});

describe.skipIf(!url)('домовые чаты: массовая проблема', () => {
  it('три соседа — одна задача «Создано ИИ» без имён и цитат; четвёртый задачу не создаёт', async () => {
    await linked(0);
    await say('1', 'Народ, у кого есть вода? у меня в 45 сухо, Марина Петровна звоните 89001234567');
    await say('2', 'у нас тоже нет');
    await say('3', '+');
    expect((await take())).toHaveLength(0); // пауза 3 минуты
    await due();
    const [b] = await take();
    expect(b!.messages.map((m) => m.author)).toEqual(['Ж1', 'Ж2', 'Ж3']);
    for (const bad of ['45', '8900', 'Марина', 'Петровна', 'Житель']) expect(JSON.stringify(b!.messages)).not.toContain(bad);
    expect(await take()).toHaveLength(0); // выдана один раз
    const result = { messages: [1, 2, 3].map((k) => ({ n: k, kind: 'complaint', topic: 'new1' })), topics: [topic('new1')] };
    expect((await reply(b!.id, result)).body).toEqual({ accepted: true });
    expect((await reply(b!.id, result)).body).toEqual({ accepted: false }); // повтор
    expect(await queued()).toEqual([]); // переписка не хранится
    const [task, ...rest] = await tasks();
    expect(rest).toHaveLength(0);
    expect(task).toMatchObject({ ai_created: true, reports: 3, house_id: houses[0], applicant_phone: null, source_kind: 'messenger', title: 'Нет воды' });
    expect(task.description).toMatch(/^Создано ИИ по домовому чату «Чат -901»\.\nСуть: Нет холодной воды во всём доме\.\nСообщили жителей: 3,/u);
    expect(task.emergency_group).not.toBeNull(); // трое жителей = три обращения по дому
    expect((await admin('GET', `/tasks/${task.id}`)).body).toMatchObject({ aiCreated: true, reports: 3 });
    expect(await sql(`select 1 from channel.outbox where org_id = $1`, [orgId])).toHaveLength(0); // жителям и в чат — ничего

    await say('4', 'и у нас нет воды');
    await due();
    const [next] = await take();
    expect(next!.topics).toMatchObject([{ ref: 'T1', status: 'task', reporters: 3 }]);
    await reply(next!.id, { messages: [{ n: 1, kind: 'complaint', topic: 'T1' }], topics: [] });
    expect(await tasks()).toMatchObject([{ reports: 4 }]);
    expect((await admin('GET', `/houses/${houses[0]}/chats`)).body.items).toMatchObject([
      { title: 'Чат -901', topics: [{ status: 'task', reporters: 4, title: 'Нет воды', taskId: task.id, taskNumber: Number(task.number) }] }]);
  });
});

describe.skipIf(!url)('домовые чаты: тема и задача', () => {
  it('задачу закрыли — новые жалобы начинают новую тему; отменили — сутки молчим', async () => {
    const [task] = await tasks();
    await sql(`update core.tasks set status = 'closed', closed_at = now() where id = $1`, [task.id]);
    await say('1', 'опять нет воды');
    await say('2', 'снова сухо в кране');
    await due();
    const [b] = await take();
    expect(b!.topics).toEqual([]);
    await reply(b!.id, { messages: [{ n: 1, kind: 'complaint', topic: 'new1' }, { n: 2, kind: 'complaint', topic: 'new1' }], topics: [topic('new1')] });
    expect(await tasks()).toHaveLength(1);
    await say('3', 'и у меня нет воды');
    await complain('T1');
    const list = await tasks();
    expect(list).toHaveLength(2);
    await sql(`update core.tasks set status = 'cancelled', closed_at = now() where id = $1`, [list[1].id]);
    for (const who of ['1', '2', '3']) await say(who, `всё ещё нет воды, житель номер ${who}`);
    await complain('T1');
    expect(await tasks()).toHaveLength(2);
  });

  it('опасное — сразу и от двоих; один человек задачу не создаёт', async () => {
    await linked(2);
    await say('1', 'в подъезде пахнет газом');
    const [b] = await take(); // без паузы
    await reply(b!.id, { messages: [{ n: 1, kind: 'hazard', topic: 'new1' }], topics: [topic('new1', { problem: 'gas', summary: 'Запах газа в подъезде', hazard: true })] });
    const before = (await tasks()).length;
    expect((await admin('GET', `/houses/${houses[2]}/chats`)).body.items[0].topics).toMatchObject([{ hazard: true, status: 'open', reason: 'few_reporters', taskId: null }]);
    await say('2', 'точно, газом несёт на весь подъезд');
    await complain('T1', { problem: 'gas', summary: 'Запах газа в подъезде' });
    const list = await tasks();
    expect(list).toHaveLength(before + 1);
    expect(list.at(-1).description).toContain('Возможна опасность');
  });
});

describe.skipIf(!url)('домовые чаты: сбои помощника', () => {
  it('помощник прислал чужую ссылку или сбой — сообщения возвращаются в очередь; после трёх неудач решают правила', async () => {
    await linked(3);
    const before = (await tasks()).length;
    await say('1', 'нет горячей воды');
    await say('2', 'тоже');
    await say('3', 'горячей воды нет с утра');
    for (let i = 0; i < 3; i++) {
      await due();
      const [b] = await take();
      const bad = { messages: [{ n: 99, kind: 'complaint', topic: null }], topics: [] };
      expect((await reply(b!.id, i === 0 ? bad : null)).body).toEqual({ accepted: false });
      expect(await queued()).toHaveLength(3);
    }
    await due();
    expect(await take()).toHaveLength(0);
    await step();
    const list = await tasks();
    expect(list).toHaveLength(before + 1);
    expect(list.at(-1)).toMatchObject({ title: 'Нет горячей воды', reports: 3 });
    expect(list.at(-1).description).toContain('ИИ не ответил');
    expect(await queued()).toEqual([]);
  });

  it('просроченная пачка: опоздавший ответ не принимается, сообщения выдаются снова', async () => {
    await linked(4);
    await say('1', 'нет света во всём доме');
    await due();
    const [b] = await take();
    await sql(`update channel.house_chat_batches set deadline_at = now() - interval '1 second' where id = $1`, [b!.id]);
    expect((await reply(b!.id, { messages: [], topics: [] })).body).toEqual({ accepted: false });
    await due();
    const [again] = await take();
    expect(again!.messages).toEqual(b!.messages);
  });
});

describe.skipIf(!url)('домовые чаты: склейка домов', () => {
  it('дом склеили с другим: чат виден у главного дома, задача уходит на него, откат возвращает как было', async () => {
    await linked(4);
    const id = (await row()).id;
    const chatsOf = async (h: number) => (await admin('GET', `/houses/${houses[h]}/chats`)).body.items.map((c: { id: string }) => c.id);
    await sql(`update core.houses set merged_into = $2, active = false where id = $1`, [houses[4], houses[5]]);
    const before = (await tasks()).length;
    for (const who of ['1', '2', '3']) await say(who, 'нет воды');
    await complain();
    expect((await tasks()).slice(before)).toMatchObject([{ address: { houseId: houses[5] } }]);
    expect(await chatsOf(5)).toContain(id);
    await sql(`update core.houses set merged_into = null, active = true where id = $1`, [houses[4]]);
    expect(await chatsOf(4)).toContain(id);
    expect(await chatsOf(5)).not.toContain(id);
  });
});

describe.skipIf(!url)('домовые чаты: гонки и чистка', () => {
  it('чат перепривязали или галочку сняли, пока помощник думал, — ответ не нужен, задачи по чужому дому нет', async () => {
    await linked(5);
    const before = (await tasks()).length;
    const three = async () => {
      for (const who of ['1', '2', '3']) await say(who, `нет воды, пишет ${who}-й`);
      await due();
      return (await take()).at(-1)!;
    };
    const all = (b: { messages: { n: number }[] }) => ({ messages: b.messages.map((m) => ({ n: m.n, kind: 'complaint', topic: 'new1' })), topics: [topic('new1')] });
    const b1 = await three();
    await admin('PUT', `/house-chats/${(await row()).id}`, { houseId: houses[6] });
    expect((await reply(b1.id, all(b1))).body).toEqual({ accepted: false });
    const b2 = await three();
    await admin('PATCH', '/settings', { houseChats: false });
    expect((await reply(b2.id, all(b2))).body).toEqual({ accepted: false });
    expect(await tasks()).toHaveLength(before);
    await step();
    expect(await sql(`select 1 from channel.house_chat_messages where org_id = $1`, [orgId])).toHaveLength(0);
    await admin('PATCH', '/settings', { houseChats: true });
  });

  it('десять соседей и два помощника одновременно — одна пачка и одна задача', async () => {
    await linked(6);
    const before = (await tasks()).length;
    const sent = await Promise.all(Array.from({ length: 10 }, (_, i) => say(String(i), `воды нет, подъезд ${i + 1}`)));
    expect(sent.every((r) => r.status === 202)).toBe(true);
    await due();
    const got = (await Promise.all([take(), take(), take()])).flat();
    expect(got).toHaveLength(1);
    const result = { messages: got[0]!.messages.map((m) => ({ n: m.n, kind: 'complaint', topic: 'new1' })), topics: [topic('new1')] };
    const answers = await Promise.all([reply(got[0]!.id, result), reply(got[0]!.id, result), say('11', 'и у нас нет')]);
    expect(answers.map((a) => a.body.accepted).filter(Boolean)).toHaveLength(2); // один ответ и одно сообщение
    expect((await tasks()).slice(before)).toMatchObject([{ reports: 10 }]);
  });

  it('поток от одного ограничен, повтор и старое не берутся; темы старше 7 дней удаляются; чужая организация не видит', async () => {
    await linked(1);
    for (let i = 0; i < 14; i++) await say('1', `вода плохая, шаг ${'а'.repeat(i + 1)}`);
    expect(await queued()).toHaveLength(10);
    await say('2', 'нет воды');
    await say('2', 'нет воды');
    await say('3', 'нет воды', { sentAt: new Date(Date.now() - 5 * 3_600_000).toISOString() });
    expect(await queued()).toHaveLength(11);
    await sql(`update channel.house_chat_topics set last_at = now() - interval '8 days' where org_id = $1`, [orgId]);
    await step();
    expect((await sql(`select distinct status from channel.house_chat_topics where org_id = $1`, [orgId])).map((r) => r.status)).toEqual(['task']);
    const other = await withOrg(t.appPool, await seedOrg(t, 'Чужая', 'other'), (db) => db.query(`select 1 from channel.house_chats`));
    expect(other.rowCount).toBe(0);
  });
});
