// Житель чужого дома в боте: контакты его организации вместо «не нашёл дом», без ложного «выполнена». Данные выдуманные.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { setOwnSections, setScopeRules } from '../../houses/index.ts';
import { withOrg } from '../../../db/pool.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { notifyStatuses } from '../service/notify.ts';

let t: TestDb;
let bot: string;
let orgId: string;
let partnerId: string;
let n = 0;
let who = 0;
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const h = (externalId: string, section: string, number: string) =>
  ({ externalId, active: true, address: { text: `${section}, Выдуманная ул, д.${number}`, street: 'Выдуманная ул', number } });

async function replies(): Promise<string[]> {
  await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [orgId]);
  const out = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  for (const m of out.body.items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return out.body.items.length > 0 ? [...out.body.items.map((m: { text: string }) => m.text), ...(await replies())] : [];
}
/** Новый житель проходит разговор: строка — текст, `[действие]` — кнопка. Все ответы бота подряд. */
function talk(...steps: string[]): Promise<string[]> {
  who++;
  return say(...steps);
}
/** Тот же житель продолжает. */
async function say(...steps: string[]): Promise<string[]> {
  const all: string[] = [];
  for (const s of steps) {
    const input = s.startsWith('[') ? { kind: 'button', button: s.slice(1, -1) } : { kind: 'message', text: s };
    await t.api.raw('POST', '/channel/events', {
      eventId: `f${++n}`, channel: 'max', chat: { id: `c-${who}`, kind: 'dialog' }, sender: { id: `u-${who}`, name: 'Тест' },
      sentAt: new Date().toISOString(), ...input,
    }, bot);
    all.push(...(await replies()));
  }
  return all;
}
const last = async () => (await t.admin.query(`select * from core.tasks where org_id = $1 order by number desc limit 1`, [orgId])).rows[0];
const total = async () => (await t.admin.query(`select count(*)::int n from core.tasks where org_id = $1`, [orgId])).rows[0].n;
const block = (on: boolean) => withOrg(t.appPool, orgId, (db) => setScopeRules(db, orgId, { foreignToDispatcher: on }));

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест бота и чужих домов');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  const agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  await admin('PATCH', '/settings', { emergencyThreshold: 100 });
  await admin('POST', '/services', { title: 'Диспетчерская', deliveryMode: 'via_master', isDefault: true });
  const items = [h('own', 'Район 1', '1'), h('uk', 'Район 8', '3'), h('uk9', 'Район 9', '3')];
  await t.api.raw('POST', '/integration/houses', { connector: 'accounting', readAt: new Date().toISOString(), items }, agent);
  await withOrg(t.appPool, orgId, (db) => setOwnSections(db, orgId, ['Район 1']));
  partnerId = (await admin('POST', '/partners', { title: 'УК «Пример»', kinds: ['management'], sections: ['Район 8', 'Район 9'], phone: '0-00-02', hours: 'пн–пт' })).body.id;
});
afterAll(async () => t?.close());

describe.skipIf(!url)('бот и дом другой организации', () => {
  it('запрет выключен — как раньше: такого дома среди своих нет', async () => {
    expect((await talk('течёт батарея', 'Выдуманная 3 кв 5')).at(-1)).toContain('Не нашёл такой дом');
    expect(await total()).toBe(0);
    await block(true);
  });

  it('телефон не проверен — обычная заявка, её получает диспетчер', async () => {
    const all = await talk('течёт батарея, Выдуманная 3 кв 5', '[nophone]', '[hz:no]', '[send]');
    expect(all.at(-1)).toContain('зарегистрирована');
    expect(all.join()).not.toContain('0-00-02');
    expect(await last()).toMatchObject({ status: 'new', needs_attention: true });
  });

  it('телефон проверен — контакты сразу после вопроса об опасности, обращение сохранено с этим результатом', async () => {
    await admin('PATCH', `/partners/${partnerId}`, { contactChecked: true });
    const all = await talk('течёт батарея, Выдуманная 3 кв 5', '[hz:no]', '[my]');
    expect(all[0]).toContain('Есть ли опасность');
    expect(all[1]).toMatch(/другая организация[\s\S]*УК «Пример»\nТелефон: 0-00-02\nКогда отвечают: пн–пт/);
    expect(all[2]).toContain('ремонт ведёт УК «Пример»');
    expect(all.join()).not.toMatch(/выполнена|Оцените/);
    const task = await last();
    expect(task).toMatchObject({ status: 'closed', resolution_kind: 'contacts_given', needs_attention: false });
    const { rows } = await t.admin.query(`select kind, phone, created_by from core.partner_referrals where task_id = $1`, [task.id]);
    expect(rows).toEqual([{ kind: 'contacts', phone: '0-00-02', created_by: null }]);
    // Второй раз о закрытии не пишем.
    expect(await withOrg(t.appPool, orgId, (db) => notifyStatuses(db, orgId))).toBe(0);
  });
});

describe.skipIf(!url)('чужой дом и опасность', () => {
  it('опасность есть, не знает или видна из слов — контактами не отделываемся, заявка у диспетчера', async () => {
    const PLACE = 'течёт батарея, Выдуманная 3 кв 5';
    const TOLD = 'сообщил в диспетчерскую';
    for (const [words, ...steps] of [[TOLD, 'пахнет газом в квартире, Выдуманная 3 кв 5'], ['зарегистрирована', PLACE, '[nophone]', '[hz:unknown]', '[send]'], [TOLD, PLACE, '[hz:yes]']]) {
      const before = await total();
      const all = await talk(...steps);
      expect(all.join('\n')).toContain(words);
      expect(all.join('\n')).not.toContain('0-00-02');
      expect(await total()).toBe(before + 1);
      expect(await last()).toMatchObject({ status: 'new', needs_attention: true, resolution_kind: null });
    }
    // Следующим проверкам нужна последняя заявка, а разговор по ней доводится до конца как обычно.
    expect((await say('[nophone]')).at(-1)).toContain('Записал в заявку');
  });

  it('контакты дал диспетчер — житель получает их, а не «выполнена»', async () => {
    const d = (await admin('POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'], memberships: [] })).body.id;
    await t.api.enroll('admin', d, 'disp');
    const task = await last();
    const give = () => t.api.call('disp', 'POST', `/tasks/${task.id}/referral`, { kind: 'contacts', partnerId });
    // Пока признак опасности не снят, контактами обращение не закрыть.
    expect((await give()).body.code).toBe('emergency_task');
    await t.admin.query(`update core.dangers set ended_at = now(), ended_how = 'dismissed', basis = 'Проверили'
      where id in (select danger_id from core.danger_reports where task_id = $1)`, [task.id]);
    await t.admin.query(`update core.tasks set hazard = null where id = $1`, [task.id]);
    expect((await give()).status).toBe(200);
    await withOrg(t.appPool, orgId, (db) => notifyStatuses(db, orgId));
    const text = (await replies()).join();
    expect(text).toContain('0-00-02');
    expect(text).not.toMatch(/выполнена|Оцените/);
  });

  it('«моё ЖЭУ» чужого дома — его организация', async () => {
    expect((await talk('[jeu]', 'Выдуманная 3')).at(-1)).toContain('УК «Пример»');
  });
});

describe.skipIf(!url)('опасность после выданных контактов', () => {
  it('пока житель дописывал, дали контакты, а он сообщил о газе — новая заявка у диспетчера, не контакты', async () => {
    await talk('течёт батарея, Выдуманная 3 кв 5', '[nophone]', '[hz:unknown]', '[send]');
    const old = await last();
    await say(`[add:${old.number}]`);
    expect((await t.api.call('disp', 'POST', `/tasks/${old.id}/referral`, { kind: 'contacts', partnerId })).status).toBe(200);
    await say('пахнет газом');
    const task = await last();
    expect(task.id).not.toBe(old.id);
    expect(task).toMatchObject({ status: 'new', needs_attention: true, hazard: 'gas', house_id: old.house_id, resolution_kind: null });
  });
});
