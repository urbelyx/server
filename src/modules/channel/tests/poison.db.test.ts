// Одно неудачное обращение не должно останавливать ответы остальным жителям.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { issueAgentKey } from '../../auth/index.ts';

let t: TestDb;
let orgId: string;
let bot: string;
let n = 0;
const send = (chat: string, text: string) => t.api.raw('POST', '/channel/events', {
  eventId: `p${++n}`, channel: 'max', kind: 'message', chat: { id: chat, kind: 'dialog' }, sender: { id: `u-${chat}`, name: 'Тест Житель' },
  sentAt: new Date().toISOString(), text,
}, bot);
const outbox = () => t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
const due = () => t.admin.query(`update channel.dialogs set process_after = now() - interval '1 second' where org_id = $1 and process_after is not null`, [orgId]);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест одного плохого сообщения');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
});
afterAll(async () => void (url && (await t.close())));

describe.skipIf(!url)('одно плохое обращение и остальные жители', () => {
  it('символ, который база не хранит, не останавливает приём', async () => {
    expect((await send('nul', 'Холодная\u0000 батарея')).status).toBe(202);
    const { rows } = await t.admin.query(`select pending from channel.dialogs where org_id = $1 and chat_id = 'nul'`, [orgId]);
    expect(rows[0].pending).toEqual(['Холодная батарея']);
  });

  it('разбор одного диалога сломался — остальные получают ответы', async () => {
    await send('broken', 'Холодная батарея');
    await send('fine', 'Холодная батарея');
    await due();
    // Испорченное состояние диалога: разбор на нём падает каждый раз.
    await t.admin.query(`update channel.dialogs set state = '{"draft": 5, "seq": "x", "warned": 1, "step": {}}' where org_id = $1 and chat_id = 'broken'`, [orgId]);
    const r = await outbox();
    expect(r.status).toBe(200);
    expect(r.body.items.map((m: { chatId: string }) => m.chatId)).toContain('fine');
    // Слова не потеряны и ждут следующей попытки, очередь на них не стоит.
    const { rows } = await t.admin.query(`select pending, process_after > now() as later from channel.dialogs where org_id = $1 and chat_id = 'broken'`, [orgId]);
    expect(rows).toEqual([{ pending: ['Холодная батарея'], later: true }]);
  });
});

/** Нажатие «Отправить» под готовой заявкой: повтор того же события, как это делают MAX и бот. */
async function pressSend(chat: string, eventId: string) {
  return t.api.raw('POST', '/channel/events', {
    eventId, channel: 'max', kind: 'button', button: 'send', chat: { id: chat, kind: 'dialog' }, sender: { id: `u-${chat}`, name: 'Тест Житель' }, sentAt: new Date().toISOString(),
  }, bot);
}

describe.skipIf(!url)('записать обращение мешают настройки организации', () => {
  it('ответ «повторите позже», а не «событие неверное»: исправили настройку — заявка дошла по тому же нажатию', async () => {
    const { rows: [service] } = await t.admin.query(`insert into core.services (org_id, title, delivery_mode) values ($1, 'Диспетчерская', 'via_master') returning id`, [orgId]);
    const draft = {
      problem: 'Холодная батарея', kind: 'no_heating', house: { houseId: null, text: 'ул. Выдуманная, 15' }, options: [], flat: '7', common: false,
      phone: '+79000000001', noPhone: false, hazard: 'no', photos: [],
    };
    await send('ready', 'Здравствуйте');
    await t.admin.query(
      `update channel.dialogs set pending = '{}', state = jsonb_build_object('step', 'confirm', 'draft', $2::jsonb, 'seq', 0) where org_id = $1 and chat_id = 'ready'`,
      [orgId, JSON.stringify(draft)],
    );
    // Службы по умолчанию нет: класть обращение некуда. На 400 бот выбросил бы нажатие, и житель ждал бы напрасно.
    expect((await pressSend('ready', 'press-1')).status).toBe(500);
    await t.admin.query(`update core.services set is_default = true where id = $1`, [service.id]);
    expect(await pressSend('ready', 'press-1')).toMatchObject({ status: 202, body: { duplicate: false } });
    const { rows } = await t.admin.query(`select applicant_phone from core.tasks where org_id = $1`, [orgId]);
    expect(rows).toEqual([{ applicant_phone: draft.phone }]);
  });
});
