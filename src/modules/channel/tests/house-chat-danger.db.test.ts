// Опасность в домовом чате: отметил помощник, пишут в тему с готовой заявкой, в тему после отмены. Данные выдуманные.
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
const one = async (id: string) => (await sql(`select hazard, description from core.tasks where id = $1`, [id]))[0];
const tasks = () => sql(`select * from core.tasks where org_id = $1 and source_external_id like 'max:house-chat:%' order by created_at`, [orgId]);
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
  orgId = await seedOrg(t, 'Тест 4-Г');
  await sql(`update core.people set roles = '{admin,dispatcher}' where org_id = $1`, [orgId]);
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  ai = (await issueAgentKey(t.appPool, orgId, 'помощник', 'assistant')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await admin('POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'via_master', isDefault: true });
  const items = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ externalId: `h${i}`, address: { text: `ул. Выдуманная, ${i}0`, street: 'Выдуманная', number: `${i}0` }, active: true }));
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items }, agent);
  for (const r of await sql(`select id from core.houses where org_id = $1 order by address->>'text'`, [orgId])) houses.push(r.id);
  await admin('PATCH', '/settings', { houseChats: true });
});
afterAll(async () => t?.close());

describe.skipIf(!url)('4: опасность в домовом чате', () => {
  it('[4-D1] помощник отметил опасность, в сути её слов нет — опасность на заявке', async () => {
    await linked(0);
    await say('1', 'в щитке что-то трещит и светится'); await say('2', 'да, жутко');
    await complain('new1', { problem: null, summary: 'Трещит щиток в подъезде', hazard: true });
    const l = await tasks();
    expect(l).toHaveLength(1);
    expect(l[0].hazard).not.toBeNull();
  });
  const waterTask = async (house: number) => {
    await linked(house);
    for (const w of ['1', '2', '3']) await say(w, 'нет воды');
    await complain('new1');
    return (await tasks()).at(-1).id as string;
  };
  /** Сосед пишет в ту же тему, помощник отмечает опасность. */
  const danger = async (text: string, who = ['2']) => {
    for (const w of who) await say(w, text);
    await due();
    const [b] = await take();
    expect((await reply(b!.id, { messages: who.map((_, i) => ({ n: i + 1, kind: 'hazard', topic: 'T1' })), topics: [topic('T1', { hazard: true })] })).status).toBeLessThan(300);
  };

  it('[4-D2] заявка по теме есть, соседи пишут о газе — авария; строка в описании одна, сколько бы ни писали', async () => {
    const id = await waterTask(1);
    await danger('ещё и пахнет газом в подъезде');
    expect((await one(id)).hazard).toBe('gas');
    await danger('газом пахнет сильнее');
    const { description } = await one(id);
    expect(description.match(/пишут об опасности/g)).toHaveLength(1);
    expect(description).not.toContain('сильнее');
  });

  it('[4-D3] заявку по теме отменили, соседи в те же сутки пишут о газе — новая заявка с опасностью', async () => {
    const id = await waterTask(2);
    // Трое пожаловались, и это уже «возможная авария»: её сначала разбирают, здесь важно только, что заявки больше нет.
    await sql(`update core.tasks set status = 'cancelled', cancel_reason = 'Ложная', closed_at = now(), emergency_group = null where id = $1`, [id]);
    await withOrg(t.appPool, orgId, (db) => houseChatStep(db, orgId));
    await danger('в подъезде пахнет газом', ['2', '3']);
    const last = (await tasks()).at(-1);
    expect(last.id).not.toBe(id);
    expect(last.hazard).not.toBeNull();
  });

  it('[6-5] опасность видна только вместе с сутью темы, а помощник её не отметил: строки программы между ними не мешают', async () => {
    await linked(3);
    for (const w of ['1', '2', '3']) await say(w, 'с потолка течёт');
    await complain('new1', { problem: 'pipe_leak', summary: 'С потолка течёт вода' });
    const { id } = (await tasks()).at(-1);
    expect((await one(id)).hazard).toBeNull();
    await say('2', 'прямо на щиток');
    await complain('T1', { problem: 'pipe_leak', summary: 'С потолка течёт вода' });
    expect((await one(id)).hazard).toBe('electric_water');
  });
});

describe.skipIf(!url)('опасность в домовом чате не пропадает', () => {
  it('помощник молчит, а на одном чате ядро ошибается — опасность в другом чате всё равно становится заявкой', async () => {
    await linked(4);
    const bad = chat;
    for (const w of ['1', '2']) await say(w, 'пахнет газом в подъезде');
    await linked(5);
    for (const w of ['1', '2']) await say(w, 'сильно пахнет газом');
    const { id } = (await sql(`select id from channel.house_chats where org_id = $1 and chat_id = $2`, [orgId, bad]))[0];
    await sql(`update channel.house_chats set process_after = now() - interval '5 minutes' where org_id = $1 and process_after is not null`, [orgId]);
    await sql(`create function test_bad_chat() returns trigger language plpgsql as $$ begin raise exception 'сбой'; end $$`);
    await sql(`create trigger test_bad_chat before insert on channel.house_chat_topics for each row when (new.house_chat_id = '${id}') execute function test_bad_chat()`);
    const before = (await tasks()).length;
    try {
      await withOrg(t.appPool, orgId, (db) => houseChatStep(db, orgId));
    } finally {
      await sql('drop function test_bad_chat cascade');
    }
    expect((await tasks()).slice(before).map((x) => x.hazard)).toEqual(['gas']);
    await withOrg(t.appPool, orgId, (db) => houseChatStep(db, orgId));
    expect((await tasks()).slice(before)).toHaveLength(2);
  });

  it('разговорчивый житель пишет об опасности — его сообщение не отбрасывается вместе с лишними', async () => {
    await linked(6);
    for (let i = 0; i < 12; i++) await say('1', `сообщение номер ${'о'.repeat(i + 1)}`);
    await say('1', 'сильно пахнет газом');
    const { urgent } = await row();
    expect(urgent).toBe(true);
  });
});
