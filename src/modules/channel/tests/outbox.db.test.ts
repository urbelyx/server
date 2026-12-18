// Очередь исходящих на настоящей базе: несколько чатов, одновременная выдача, порядок внутри диалога.
// Регрессия 15.12: при двух и более сообщениях в выдаче сортировка падала (дата из базы приходила как Date).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let bot: string;
let orgId: string;
const CHATS = ['chat-a', 'chat-b', 'chat-c'];
type Item = { id: string; chatId: string; text: string; createdAt: string };

const poll = async (limit = 20): Promise<Item[]> => {
  const r = await t.api.raw('GET', `/channel/outbox?wait=0&limit=${limit}`, undefined, bot);
  expect(r.status).toBe(200);
  return r.body.items;
};
const ack = (id: string) => t.api.raw('POST', `/channel/outbox/${id}/result`, { ok: true }, bot);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест очереди');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  // По три сообщения в каждый чат, вперемешку: a1 b1 c1 a2 b2 c2 a3 b3 c3.
  for (let n = 1; n <= 3; n++) {
    for (const chat of CHATS) {
      await t.admin.query(`insert into channel.outbox (org_id, channel, chat_id, text) values ($1, 'max', $2, $3)`, [orgId, chat, `${chat}:${n}`]);
    }
  }
});
afterAll(async () => t?.close());

describe.skipIf(!url)('очередь исходящих', () => {
  it('одновременные запросы: каждый чат выдан один раз, только первое сообщение, ответ по времени, даты строками', async () => {
    const pages = await Promise.all([poll(), poll(), poll()]);
    const all = pages.flat();
    expect(all.map((m) => m.text).sort()).toEqual(['chat-a:1', 'chat-b:1', 'chat-c:1']);
    for (const page of pages) {
      const times = page.map((m) => m.createdAt);
      expect(times).toEqual([...times].sort());
      for (const m of page) expect(m.createdAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    }
    // Пока первые не подтверждены, следующие сообщения тех же чатов не выдаются.
    expect(await poll()).toEqual([]);
    for (const m of all) expect((await ack(m.id)).status).toBe(204);
  });

  it('порядок внутри каждого диалога сохраняется до конца очереди', async () => {
    const seen: Record<string, string[]> = { 'chat-a': ['chat-a:1'], 'chat-b': ['chat-b:1'], 'chat-c': ['chat-c:1'] };
    for (let round = 0; round < 3; round++) {
      const page = await poll();
      expect(page.length).toBeLessThanOrEqual(CHATS.length);
      expect(new Set(page.map((m) => m.chatId)).size).toBe(page.length);
      for (const m of page) {
        seen[m.chatId]!.push(m.text);
        await ack(m.id);
      }
    }
    for (const chat of CHATS) expect(seen[chat]).toEqual([`${chat}:1`, `${chat}:2`, `${chat}:3`]);
    expect(await poll()).toEqual([]);
  });

  it('неподтверждённое сообщение задерживает только свой чат', async () => {
    for (const chat of ['chat-x', 'chat-y']) {
      for (const n of [1, 2]) {
        await t.admin.query(`insert into channel.outbox (org_id, channel, chat_id, text) values ($1, 'max', $2, $3)`, [orgId, chat, `${chat}:${n}`]);
      }
    }
    const first = await poll();
    expect(first.map((m) => m.text)).toEqual(['chat-x:1', 'chat-y:1']);
    await ack(first.find((m) => m.chatId === 'chat-y')!.id);
    expect((await poll()).map((m) => m.text)).toEqual(['chat-y:2']);
  });
});
