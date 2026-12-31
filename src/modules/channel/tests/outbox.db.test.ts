// Очередь исходящих на настоящей базе: несколько чатов, одновременная выдача, порядок внутри диалога.
// Регрессия 15.12: при двух и более сообщениях в выдаче сортировка падала (дата из базы приходила как Date).
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../../app.ts';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { pollOutbox } from '../service/outbox.ts';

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
const put = (chat: string) => t.admin.query(`insert into channel.outbox (org_id, channel, chat_id, text) values ($1, 'max', $2, $3)`, [orgId, chat, `${chat}:1`]);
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

describe.skipIf(!url)('бот перезапускается', () => {
  it('пока ждал сообщений: прежнему ожиданию ничего не выдаётся, новый запуск получает ответ жителю сразу, а не через две минуты', async () => {
    const app = buildApp({ pool: t.appPool, rateLimits: { perMinute: 0, loginPerMinute: 0 } });
    const base = await app.listen({ host: '127.0.0.1', port: 0 });
    const restart = new AbortController();
    const left = fetch(`${base}/channel/outbox?wait=5&limit=20`, { headers: { authorization: `Bearer ${bot}` }, signal: restart.signal }).catch(() => 'ушёл');
    await sleep(300);
    restart.abort();
    expect(await left).toBe('ушёл');
    await put('chat-z');
    await sleep(1500); // прежнее ожидание смотрит в очередь раз в секунду
    expect((await poll()).map((m) => m.text)).toEqual(['chat-z:1']);
    app.server.closeAllConnections(); // fetch сразу открывает запасное соединение и держит его четыре секунды
    await app.close();
  });

  it('пока ядро выбирало сообщения: выдача отменяется', async () => {
    await put('chat-w');
    let looked = 0;
    expect(await pollOutbox(t.appPool, orgId, orgId, 0, 20, { gone: () => ++looked > 1, stopping: () => false })).toEqual([]);
    expect((await poll()).map((m) => m.text)).toEqual(['chat-w:1']);
  });
});

describe.skipIf(!url)('MAX или наш интернет недоступны', () => {
  const refused = (id: string, retry = true) => t.api.raw('POST', `/channel/outbox/${id}/result`, { ok: false, error: 'MAX: ответ 503', retry }, bot);
  const row = async (id: string) =>
    (await t.admin.query(`select failed_at is not null as failed, extract(epoch from leased_until - clock_timestamp())::int as pause from channel.outbox where id = $1`, [id])).rows[0];
  const tried = (id: string, times: number) => t.admin.query(`update channel.outbox set attempts = $2, leased_until = null where id = $1`, [id, times]);

  it('ответ жителю не снимается ни через минуту, ни через полчаса: пробуем дальше не реже раза в две минуты, и он уходит', async () => {
    await put('chat-m');
    const [m] = await poll();
    for (const times of [1, 5, 20, 100]) {
      await tried(m!.id, times);
      await refused(m!.id);
      const { failed, pause } = await row(m!.id);
      expect([times, failed]).toEqual([times, false]);
      expect(pause).toBeGreaterThan(0);
      expect(pause).toBeLessThanOrEqual(120);
    }
    await tried(m!.id, 100);
    expect((await poll()).map((x) => x.text)).toEqual(['chat-m:1']);
    expect((await ack(m!.id)).status).toBe(204);
  });

  it('около восьми часов подряд не принимает — в «Неотправленные», чтобы позвонил человек; отказ окончательный — туда сразу', async () => {
    await put('chat-n');
    const [m] = await poll();
    await tried(m!.id, 250);
    await refused(m!.id);
    expect((await row(m!.id)).failed).toBe(true);
    await put('chat-k');
    const [k] = await poll();
    await refused(k!.id, false);
    expect((await row(k!.id)).failed).toBe(true);
  });

  it('неотправленный ответ бота о счёте: сотрудник без прав на деньги сумм не видит, копия жителю уходит целой', async () => {
    const text = `Лицевой счёт 900001: ул. Выдуманная, 1, кв. 5\nКвитанция за ноябрь 2026: к оплате 5\u00a0400,17 ₽.\nЗадолженность: 12\u00a0345,60 ₽, не оплачено месяцев: 4.\n${'Счётчик: поверка до 01.01.2030. '.repeat(12)}`;
    await t.admin.query(`insert into channel.outbox (org_id, channel, chat_id, text, failed_at) values ($1, 'max', 'chat-s', $2, now())`, [orgId, text]);
    const seen = (await t.api.call('admin', 'GET', '/resident-messages/failed')).body.items.find((x: { text: string }) => x.text.startsWith('Лицевой счёт 900001'));
    expect(seen.text).toContain('к оплате сумма скрыта.');
    expect(seen.text).toContain('Задолженность: сумма скрыта, не оплачено месяцев: 4.');
    expect(seen.text).toContain('Лицевой счёт 900001: ул. Выдуманная, 1, кв. 5');
    expect(seen.text).not.toMatch(/₽|400|345/);
    expect(seen.text.length).toBeLessThanOrEqual(300);
    expect((await t.api.call('admin', 'POST', `/resident-messages/failed/${seen.id}/retry`)).status).toBe(204);
    expect((await poll()).find((m) => m.chatId === 'chat-s')!.text).toBe(text);
  });
});
