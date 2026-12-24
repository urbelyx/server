// Наплыв обращений и среди них опасность. Нагрузка 24.12: 1000 жителей сразу, и слова «пахнет газом» ждали разбора,
// а ответы — отправки в общей очереди: заявка об опасности появлялась у диспетчера через две-три минуты.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { HAZARD_REPLIES } from '../../hazard/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';

type Item = { id: string; chatId: string; text: string };

let t: TestDb;
let bot: string;
let orgId: string;
let n = 0;

const send = async (who: string, extra: object) => {
  const r = await t.api.raw('POST', '/channel/events', {
    eventId: `e${++n}`, channel: 'max', kind: 'message', chat: { id: who, kind: 'dialog' }, sender: { id: `u-${who}`, name: 'Тест Житель' }, sentAt: new Date().toISOString(), ...extra,
  }, bot);
  expect(r.status).toBe(202);
};
/** Житель замолчал ago назад: пауза «дописывает» прошла. */
const silent = (who: string, ago: string) => t.admin.query(
  `update channel.dialogs set process_after = now() - $3::interval where org_id = $1 and chat_id like $2 and process_after is not null`, [orgId, who, ago]);
const say = (who: string, text: string) => t.admin.query(`insert into channel.outbox (org_id, channel, chat_id, text) values ($1, 'max', $2, $3)`, [orgId, who, text]);
/** Что бот отправит следующим; отправка подтверждается. */
async function next(limit = 1): Promise<Item[]> {
  const r = await t.api.raw('GET', `/channel/outbox?wait=0&limit=${limit}`, undefined, bot);
  expect(r.status).toBe(200);
  for (const m of r.body.items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return r.body.items;
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест наплыва');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await t.api.call('admin', 'POST', '/services', { title: 'ЖЭУ 1', deliveryMode: 'via_master', isDefault: true });
  const house = { externalId: 'h1', address: { text: 'ул. Выдуманная, 15', street: 'Выдуманная', number: '15' }, active: true };
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items: [house] }, agent);
});
beforeEach(async () => {
  if (!url) return;
  await t.admin.query(`update channel.outbox set sent_at = now() where org_id = $1`, [orgId]);
  await t.admin.query(`update channel.dialogs set process_after = null, pending = '{}' where org_id = $1`, [orgId]);
});
afterAll(async () => t?.close());

describe.skipIf(!url)('наплыв обращений, среди них опасность', () => {
  it('слова об опасности разбираются раньше слов тех, кто замолчал до неё', async () => {
    await send('gas', { text: 'Пахнет газом' });
    expect(await next()).toMatchObject([{ chatId: 'gas', text: HAZARD_REPLIES.gas }]);
    for (let i = 0; i < 25; i++) await send(`crowd-${i}`, { text: 'не горит лампочка' });
    await silent('crowd-%', '1 minute');
    await silent('gas', '1 second');
    // За один раз разбираются двадцать разговоров, а раньше замолчали двадцать пять.
    expect(await next()).toMatchObject([{ chatId: 'gas', text: expect.stringContaining('адрес') }]);
  });

  it('ответы — тоже первыми, весь разговор: памятка, вопросы, проверка и номер заявки', async () => {
    for (let i = 0; i < 30; i++) await say(`wait-${i}`, 'Номер квартиры?');
    await send('smoke', { text: 'Пахнет газом в подъезде, Выдуманная 15 кв 7' });
    expect(await next()).toMatchObject([{ chatId: 'smoke', text: HAZARD_REPLIES.gas }]);
    await silent('smoke', '1 second');
    expect(await next()).toMatchObject([{ chatId: 'smoke', text: expect.stringContaining('телефон') }]);
    await send('smoke', { contact: { phone: '+79000000000', verified: true } });
    expect(await next()).toMatchObject([{ chatId: 'smoke', text: expect.stringContaining('Проверьте заявку') }]);
    await send('smoke', { kind: 'button', button: 'send' });
    expect(await next()).toMatchObject([{ chatId: 'smoke', text: expect.stringMatching(/Заявка №\d+ принята/) }]);
    expect((await next())[0]!.chatId).toBe('wait-0');
  });

  it('опасность названа не словами, а кнопкой — дальше он тоже первый', async () => {
    await send('leak', { text: 'течёт батарея, Выдуманная 15 кв 8' });
    await silent('leak', '1 second');
    await send('leak', { contact: { phone: '+79000000001', verified: true } });
    await next(20);
    await next(20);
    for (let i = 0; i < 30; i++) await say(`wait-${i}`, 'Номер квартиры?');
    await send('leak', { kind: 'button', button: 'hz:yes' });
    expect(await next()).toMatchObject([{ chatId: 'leak', text: expect.stringContaining('Проверьте заявку') }]);
  });

  it('через полчаса после слов об опасности — в общей очереди', async () => {
    await send('old', { text: 'Пахнет газом' });
    await next();
    await t.admin.query(`update channel.dialogs set process_after = null, state = state || $2 where org_id = $1 and chat_id = 'old'`, [orgId, { danger: new Date(Date.now() - 31 * 60_000).toISOString() }]);
    await say('wait-1', 'Номер квартиры?');
    await say('old', 'Заявка выполнена');
    expect((await next(2)).map((m) => m.chatId)).toEqual(['wait-1', 'old']);
  });
});
