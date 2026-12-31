// Помощник (ИИ) в разборе текста жителя на настоящей базе: очередь, обезличивание, проверка ярлыков, опоздание, дописал.
// Помощника изображает проверка: забирает запрос и отвечает сама. Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { takeRequests } from '../service/assist.ts';

let t: TestDb;
let bot: string;
let ai: string;
let orgId: string;
let n = 0;
let chatNo = 0;
let chat = { id: 'c0', kind: 'dialog' };
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const send = (text: string) =>
  t.api.raw('POST', '/channel/events', {
    eventId: `ai${++n}`, channel: 'max', kind: 'message', chat, sender: { id: chat.id, name: 'Тест' }, sentAt: new Date().toISOString(), text,
  }, bot);
const newChat = () => (chat = { id: `ai-chat-${++chatNo}`, kind: 'dialog' });
/** Пауза «житель дописывает» не ждётся; срок помощника — тоже, если попросили. */
const due = () => t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null and cardinality(pending) > 0 and not (state ? 'ai')`, [orgId]);
async function botStep(): Promise<string[]> {
  await due();
  const out = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  for (const m of out.body.items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return out.body.items.map((m: { text: string }) => m.text);
}
const take = async () => (await t.api.raw('GET', '/ai/requests?wait=0', undefined, ai)).body.items as { id: string; text: string; problems: { code: string }[] }[];
const answer = (id: string, result: object | null, extra: object = {}) =>
  t.api.raw('POST', `/ai/requests/${id}/answer`, result ? { ok: true, result, latencyMs: 900, model: 'test', ...extra } : { ok: false, error: 'timeout' }, ai);
const problem = (code: string | null, confidence = 0.9) => ({ intent: 'problem', problem: code, hazard: false, reference: null, confidence });
const dialog = async () => (await t.admin.query(`select state, pending from channel.dialogs where org_id = $1 and chat_id = $2`, [orgId, chat.id])).rows[0];
const ODD = 'Выдуманная 15 кв 7, у нас батарея булькает и шипит, сосед Иван Петрович звонил 89001234567';

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест помощника');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  ai = (await issueAgentKey(t.appPool, orgId, 'помощник', 'assistant')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await admin('POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'via_master', isDefault: true });
  const house = { externalId: 'h1', address: { text: 'ул. Выдуманная, 15', street: 'Выдуманная', number: '15' }, active: true };
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: [house] }, agent);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('помощник в разборе текста жителя', () => {
  it('права: бот не забирает запросы помощника, помощник не пишет за бота', async () => {
    expect((await t.api.raw('GET', '/ai/requests', undefined, bot)).status).toBe(403);
    expect((await t.api.raw('POST', '/channel/events', { eventId: 'x', channel: 'max', kind: 'started', chat, sender: { id: '1' }, sentAt: new Date().toISOString() }, ai)).status).toBe(403);
  });

  it('галочка выключена — запросов нет, бот отвечает по правилам сразу; «15, у нас» — дом 15, а не 15у', async () => {
    newChat();
    await send(ODD);
    expect((await botStep()).length).toBeGreaterThan(0);
    expect(await take()).toHaveLength(0);
    expect((await dialog()).state.draft.house).toMatchObject({ text: 'ул. Выдуманная, 15' });
  });

  it('галочка включена: в ИИ только обезличенный текст; ответ вовремя — вид неисправности от помощника', async () => {
    expect((await admin('PATCH', '/settings', { residentAi: true })).body.residentAi).toBe(true);
    newChat();
    await send(ODD);
    expect(await botStep()).toEqual([]); // ждём помощника
    const [req, ...rest] = await take();
    expect(rest).toHaveLength(0);
    expect(req!.text).toContain('батарея булькает');
    for (const bad of ['Выдуманн', '8900', 'Иван', 'Петрович', 'кв 7', '15']) expect(req!.text).not.toContain(bad);
    expect(req!.problems.map((p) => p.code)).toContain('pipe_leak');
    expect(await take()).toHaveLength(0); // выдаётся один раз
    expect((await answer(req!.id, problem('pipe_leak'))).body).toEqual({ accepted: true });
    expect((await answer(req!.id, problem('pipe_leak'))).status).toBe(200); // повтор безопасен
    const texts = await botStep();
    expect(texts.at(-1)).toMatch(/опасн/iu); // вид известен — дальше вопрос про опасность
    const { state } = await dialog();
    expect(state.draft).toMatchObject({ kind: 'pipe_leak', kindByAi: true, flat: '7', phone: '+79001234567' });
    expect(state.ai).toBeNull();
  });

});

describe.skipIf(!url)('помощник: сбои и гонки', () => {
  it('ярлык не из списка ядра не принимается — разбор по правилам', async () => {
    newChat();
    await send(ODD);
    await botStep();
    const [req] = await take();
    expect((await answer(req!.id, problem('broken_spaceship'))).body).toEqual({ accepted: false });
    await botStep();
    expect((await dialog()).state.draft).toMatchObject({ kind: null });
    const row = (await t.admin.query(`select status, error from channel.ai_requests where id = $1`, [req!.id])).rows[0];
    expect(row).toEqual({ status: 'failed', error: 'bad_label' });
  });

  it('житель дописал, пока помощник думал: старый ответ не используется, ставится новый запрос', async () => {
    newChat();
    await send(ODD);
    await botStep();
    const [old] = await take();
    await send('и ещё в ванной мокро');
    await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and chat_id = $2`, [orgId, chat.id]);
    await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
    expect((await answer(old!.id, problem('pipe_leak'))).body).toEqual({ accepted: false });
    const [fresh] = await take();
    expect(fresh!.text).toContain('в ванной мокро');
    expect((await answer(fresh!.id, problem('pipe_leak'))).body).toEqual({ accepted: true });
  });

  it('ответ опоздал — житель уже получил ответ по правилам', async () => {
    newChat();
    await send(ODD);
    await botStep();
    const [req] = await take();
    await t.admin.query(`update channel.ai_requests set deadline_at = now() - interval '1 second' where id = $1`, [req!.id]);
    await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and chat_id = $2`, [orgId, chat.id]);
    expect((await botStep()).length).toBeGreaterThan(0);
    expect((await answer(req!.id, problem('pipe_leak'))).body).toEqual({ accepted: false });
    expect((await dialog()).state.draft.kindByAi).toBeFalsy();
  });

});

describe.skipIf(!url)('помощник: когда не ждём', () => {
  it('команда («отмена») — помощника не ждём и запрос не ставим', async () => {
    newChat();
    await send(ODD);
    await botStep();
    const [req] = await take();
    await answer(req!.id, problem('pipe_leak'));
    await botStep();
    await send('Отмена');
    await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and chat_id = $2`, [orgId, chat.id]);
    expect((await botStep()).length).toBeGreaterThan(0);
    expect(await take()).toEqual([]);
  });

  it('помощник тормозит (3 подряд без ответа) — житель не ждёт; пробный запрос раз в минуту; ответил вовремя — снова ждём', async () => {
    await t.admin.query(`update channel.ai_requests set created_at = now() - interval '20 minutes' where org_id = $1`, [orgId]);
    await t.admin.query(`update channel.ai_requests set status = 'late', created_at = now() - interval '2 minutes'
      where id in (select id from channel.ai_requests where org_id = $1 order by id limit 3)`, [orgId]);
    newChat();
    await send(ODD);
    expect((await botStep()).length).toBeGreaterThan(0);
    const [probe] = await take();
    expect(probe).toBeDefined();
    newChat();
    await send(ODD);
    expect((await botStep()).length).toBeGreaterThan(0);
    expect(await take()).toEqual([]);
    expect((await answer(probe!.id, problem('pipe_leak'))).body).toEqual({ accepted: true });
    await t.admin.query(`update channel.ai_requests set created_at = now() - interval '2 minutes' where id = $1`, [probe!.id]);
    newChat();
    await send(ODD);
    expect(await botStep()).toEqual([]);
    expect(await take()).toHaveLength(1);
  });

  it('помощник молчит — новые запросы не ставятся, житель не ждёт', async () => {
    newChat();
    await send(ODD);
    await botStep();
    await t.admin.query(`update channel.ai_requests set created_at = now() - interval '1 minute', status = 'waiting', taken_at = null
      where id = (select id from channel.ai_requests where org_id = $1 order by created_at desc limit 1)`, [orgId]);
    newChat();
    await send(ODD);
    expect((await botStep()).length).toBeGreaterThan(0);
    expect((await admin('PATCH', '/settings', { residentAi: false })).status).toBe(200);
  });
});

describe.skipIf(!url)('помощник перезапускается', () => {
  it('помощник ушёл, пока ядро выбирало запрос: выдача отменяется, и следующий запуск помощника запрос получает', async () => {
    await admin('PATCH', '/settings', { residentAi: true });
    newChat();
    await send(ODD);
    await botStep();
    let looked = 0;
    expect(await takeRequests(t.appPool, orgId, 0, 5, { gone: () => ++looked > 1, stopping: () => false })).toEqual([]);
    expect(looked).toBe(2);
    expect(await take()).toHaveLength(1);
  });
});
