// Сквозная проверка канала жителей на настоящей базе: бот присылает события, забирает ответы, заявка становится задачей.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

let t: TestDb;
let bot: string;
let n = 0;
let orgId: string;
const ids: Record<string, string> = {};
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const chat = { id: 'chat-1', kind: 'dialog' };
const ev = (extra: object) => ({
  eventId: `e${++n}`, channel: 'max', kind: 'message', chat, sender: { id: 'u-1', name: 'Тест Житель' }, sentAt: new Date().toISOString(), ...extra,
});
const send = (extra: object) => t.api.raw('POST', '/channel/events', ev(extra), bot);
/** Пауза «житель дописывает» в проверке не ждётся: срок разбора сдвигается на сейчас. */
const skipPause = () => t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [orgId]);
async function replies(): Promise<{ text: string; buttons: { action: string | null }[][] }[]> {
  await skipPause();
  const out = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  expect(out.status).toBe(200);
  for (const m of out.body.items) expect((await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot)).status).toBe(204);
  const more = out.body.items.length > 0 ? await replies() : [];
  return [...out.body.items, ...more];
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест канала');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.svc = (await admin('POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'via_master', isDefault: true })).body.id;
  ids.leak = (await admin('POST', '/work-types', { code: 'leak', title: 'Течь', dueMinutes: 120 })).body.id;
  const house = { externalId: 'h1', address: { text: 'ул. Выдуманная, 15', street: 'Выдуманная', number: '15' }, active: true };
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: [house] }, agent);
  // Только код без уточнения: «течёт батарея» даёт pipe_leak.heating, его нет в словаре — берётся pipe_leak.
  await admin('PUT', '/integration/topic-codes', { items: [{ connector: 'messenger', topicCode: 'pipe_leak', workTypeId: ids.leak }] });
  const topic = { title: 'Аварийные телефоны', answer: 'Тест: 112, диспетчерская 0-00-00', buttons: ['new_request'], status: 'agreed' };
  const saved = await admin('PUT', '/reference/topics/emergency_phones', topic);
  expect(saved.status).toBe(200);
  expect(saved.body.updatedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('канал жителей', () => {
  it('сотрудник и агент не могут работать за бота; бот не видит справку', async () => {
    expect((await admin('POST', '/channel/events', ev({ text: 'привет' }))).status).toBe(403);
    expect((await t.api.raw('GET', '/reference/topics', undefined, bot)).status).toBe(403);
  });

  it('заявка: сообщения по частям склеиваются; опасность — заявка сразу, с видом работ и номером, телефон дописан в неё же', async () => {
    await send({ text: 'течёт батарея' });
    await send({ text: 'Выдуманная 15 кв 7, вода на щиток' });
    const first = await replies();
    expect(first[0]!.text).toContain('электричеством'); // предупреждение до разбора
    expect(first.at(-1)!.text).toContain('Об опасности уже сообщил в диспетчерскую, заявка №1');
    expect(first.at(-1)!.text).toContain('телефон');
    const all = async () => (await t.admin.query(`select t.* from core.tasks t join channel.task_links l on l.task_id = t.id where t.org_id = $1`, [orgId])).rows;
    const [raised] = await all();
    expect(raised).toMatchObject({ work_type_id: ids.leak, source_kind: 'messenger', applicant_phone: null, needs_attention: false });
    expect(raised.address).toMatchObject({ text: 'ул. Выдуманная, 15', premise: '7' });
    expect(raised.description).toContain('Житель: есть опасность');
    await send({ contact: { phone: '+79000000000', verified: true } });
    const card = await replies();
    expect(card.at(-1)!.text).toContain('ул. Выдуманная, 15');
    expect(card.at(-1)!.text).toContain('+79000000000');
    await send({ kind: 'button', button: 'send' });
    await replies();
    expect(await all()).toEqual([expect.objectContaining({ id: raised.id, applicant_phone: '+79000000000', original_text: 'течёт батарея, вода на щиток' })]);
    ids.task = raised.id;
  });

});

describe.skipIf(!url)('канал жителей: вопрос вместе с неисправностью', () => {
  it('«батареи холодные, сделайте перерасчёт» — ответ справки, и заявка доходит до диспетчера', async () => {
    const topic = { title: 'Перерасчёт', answer: 'Тест: перерасчёт делает абонентский отдел', buttons: ['main_menu'], status: 'agreed' };
    expect((await admin('PUT', '/reference/topics/recalculation', topic)).status).toBe(200);
    const other = { chat: { id: 'chat-2', kind: 'dialog' }, sender: { id: 'u-2', name: 'Тест Житель 2' } };
    await send({ ...other, text: 'Выдуманная 15 кв 8, батареи холодные, сделайте перерасчёт' });
    const first = await replies();
    expect(first.map((m) => m.text)).toEqual([topic.answer, expect.stringContaining('А о неисправности оформлю отдельную заявку')]);
    await send({ ...other, contact: { phone: '+79000000002', verified: true } });
    expect((await replies()).at(-1)!.text).toContain('Проверьте заявку');
    await send({ ...other, kind: 'button', button: 'send' });
    expect((await replies())[0]!.text).toContain('зарегистрирована');
    const { rows } = await t.admin.query(`select description, address from core.tasks where org_id = $1 and applicant_phone = '+79000000002'`, [orgId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].description).toContain('батареи холодные, сделайте перерасчёт');
    expect(rows[0].address).toMatchObject({ premise: '8' });
  });
});

describe.skipIf(!url)('канал жителей: очередь', () => {
  it('повтор события не обрабатывается', async () => {
    const e = ev({ kind: 'button', button: 'menu' });
    expect((await t.api.raw('POST', '/channel/events', e, bot)).body).toEqual({ accepted: true, duplicate: false });
    expect((await t.api.raw('POST', '/channel/events', e, bot)).body).toEqual({ accepted: true, duplicate: true });
    expect(await replies()).toHaveLength(1);
  });

  it('«срочно» — телефоны из справки организации', async () => {
    await send({ text: 'СРОЧНО' });
    expect((await replies())[0]!.text).toContain('Тест: 112');
  });

  it('житель узнаёт о ходе работ', async () => {
    await t.admin.query(`update core.tasks set status = 'cancelled', cancel_reason = 'тест' where id = $1`, [ids.task]);
    await t.admin.query(`update channel.task_links set notified_status = 'new' where org_id = $1`, [orgId]);
    await new Promise((r) => setTimeout(r, 15_100));
    const notes = await replies();
    expect(notes.map((m) => m.text).join('\n')).toContain('№1');
  }, 20_000);

  it('сообщение не подтверждено — выдаётся снова; временный отказ — повтор', async () => {
    await send({ kind: 'button', button: 'menu' });
    const a = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
    expect(a.body.items).toHaveLength(1);
    expect((await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot)).body.items).toHaveLength(0);
    const id = a.body.items[0].id;
    expect((await t.api.raw('POST', `/channel/outbox/${id}/result`, { ok: false, error: 'тест', retry: true }, bot)).status).toBe(204);
    await t.admin.query(`update channel.outbox set leased_until = now() - interval '1 second' where id = $1`, [id]);
    expect((await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot)).body.items[0].id).toBe(id);
  });
});
