// Счёт жителя в боте на настоящей базе и выдуманных данных: галочка, проверка личности, сотрудник, снятие, поверка.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { runAccountJobs } from '../service/account-jobs.ts';

let t: TestDb;
let bot: string;
let agent: string;
let n = 0;
let orgId: string;
const ids: Record<string, string> = {};
const admin = (method: string, path: string, body?: unknown) => t.api.call('admin', method, path, body);
const ev = (user: string, extra: object) => ({
  eventId: `e${++n}`, channel: 'max', kind: 'message', chat: { id: `chat-${user}`, kind: 'dialog' }, sender: { id: user, name: `Житель ${user}` },
  sentAt: new Date().toISOString(), ...extra,
});
const send = (user: string, extra: object) => t.api.raw('POST', '/channel/events', ev(user, extra), bot);
const button = (user: string, b: string) => send(user, { kind: 'button', button: b });
const say = (user: string, text: string) => send(user, { text });
const contact = (user: string, phone: string) => send(user, { contact: { phone, verified: true } });
const push = (path: string, body: object, readAt = '2026-12-10T08:00:00Z') => t.api.raw('POST', path, { connector: 'accounting', readAt, ...body }, agent);

async function replies(): Promise<string[]> {
  await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [orgId]);
  const out = await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  for (const m of out.body.items) await t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, bot);
  return out.body.items.length > 0 ? [...out.body.items.map((m: { text: string }) => m.text), ...(await replies())] : [];
}
const links = () => t.admin.query(`select status, method, reason from channel.account_links where org_id = $1 order by created_at`, [orgId]);

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест счетов в боте');
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  agent = (await issueAgentKey(t.appPool, orgId, 'агент')).token;
  ids.disp = (await admin('POST', '/people', { name: 'Тест Диспетчер', roles: ['dispatcher'] })).body.id;
  await t.api.enroll('admin', ids.disp, 'disp');
  await push('/integration/houses', { items: [{ externalId: 'h1', address: { text: 'ул. Выдуманная, 15' }, active: true }] });
  await push('/integration/accounts', { items: ['1', '2', '3', '4', '5', '6'].map((i) => (
    { externalId: `a${i}`, number: `90000${i}`, houseExternalId: 'h1', premise: i, active: true })) });
  // У 900001 сумма своя; 900002–900006 — одинаковые 100 ₽ (сумма не годится, спросим «начислено»).
  await push('/integration/receipt-snapshots', { cursor: 'r1', fullEnd: true, period: '2026-11', complete: true, items: [
    { accountExternalId: 'a1', charged: '900', toPay: '700.50' },
    ...['2', '3', '4', '5', '6'].map((i) => ({ accountExternalId: `a${i}`, charged: `${i}00.00`, toPay: '100' })),
  ] });
  await push('/integration/contacts', { full: true, fullEnd: true, cursor: 'c1', items: [
    { accountExternalId: 'a1', payerName: 'Тестов Т. Т.', phones: [{ number: '79000000001', kind: 'mobile' }] },
    { accountExternalId: 'a2', payerName: 'Пробная П. П.', phones: [{ number: '79000000002', kind: 'mobile' }] },
  ] });
  const soon = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
  await push('/integration/meters', { full: true, fullEnd: true, cursor: 'm1', items: [
    { externalId: 'm1', accountExternalId: 'a1', service: 'Холодная вода', nextVerificationOn: soon, active: true },
  ] });
});
afterAll(async () => t?.close());

describe.skipIf(!url)('счёт жителя в боте: проверка личности', () => {
  it('галочка выключена (по умолчанию): кнопки нет, «мой долг» не показывает счёт', async () => {
    await button('u1', 'menu');
    await say('u1', 'мой долг');
    const out = (await replies()).join('\n');
    expect(out).not.toMatch(/лицевой счёт|квитанц/i);
    expect((await links()).rows).toEqual([]);
  });

  it('телефон совпал, сумма совпала — привязка сразу, сводка без ФИО', async () => {
    expect((await admin('PATCH', '/settings', { residentAccounts: true })).body.residentAccounts).toBe(true);
    await button('u1', 'acc:start');
    expect((await replies()).at(-1)).toContain('Поделиться номером');
    await contact('u1', '+79000000001');
    await replies();
    await say('u1', '900001');
    expect((await replies()).at(-1)).toContain('«Итого к оплате» из квитанции за ноябрь 2026');
    await say('u1', '700,50');
    const out = (await replies()).join('\n');
    expect(out).toContain('Готово, счёт привязан.');
    expect(out).toContain('к оплате 700,50');
    expect(out).not.toContain('Тестов');
    expect((await links()).rows).toEqual([{ status: 'confirmed', method: 'phone', reason: null }]);
  });

  it('частая сумма — спрашиваем «начислено»; телефон не совпал — ждёт сотрудника', async () => {
    await contact('u2', '+79000000099');
    await button('u2', 'acc:start');
    await say('u2', '900002');
    expect((await replies()).at(-1)).toContain('«Начислено»');
    await say('u2', '200');
    expect((await replies()).at(-1)).toContain('Передали сотруднику');
    expect((await links()).rows.at(-1)).toEqual({ status: 'pending', method: null, reason: 'phone_mismatch' });
  });

  it('сотрудник видит ждущую без телефонов и сумм, подтверждает; повтор — 409', async () => {
    const list = await t.api.call('disp', 'GET', '/account-links?status=pending');
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ accountNumber: '900002', premise: '2', residentName: 'Житель u2', reason: 'phone_mismatch' });
    expect(JSON.stringify(list.body)).not.toMatch(/7900000|200\.00/);
    const id = list.body.items[0].id;
    expect((await t.api.call('disp', 'POST', `/account-links/${id}/confirm`)).body).toMatchObject({ status: 'confirmed', method: 'staff' });
    expect((await t.api.call('disp', 'POST', `/account-links/${id}/confirm`)).status).toBe(409);
    expect((await t.api.call('disp', 'POST', `/account-links/${id}/reject`)).status).toBe(409);
  });

});

describe.skipIf(!url)('счёт жителя в боте: пауза, поверка, снятие', () => {
  it('три неудачи за сутки — пауза', async () => {
    await contact('u3', '+79000000003');
    for (let i = 0; i < 3; i += 1) {
      await button('u3', 'acc:start');
      await say('u3', '900001');
      await replies();
      await say('u3', '1');
      await replies();
    }
    await button('u3', 'acc:start');
    await say('u3', '900001');
    expect((await replies()).at(-1)).toContain('Слишком много');
  });

  it('напоминание о поверке: без галочки нет; с галочкой — один раз, только подтверждённым', async () => {
    const day = new Date('2026-12-21T07:00:00Z');
    expect((await runAccountJobs(t.appPool, day)).reminded).toBe(0);
    await admin('PATCH', '/settings', { meterReminders: true });
    expect((await runAccountJobs(t.appPool, new Date('2026-12-21T22:00:00Z'))).reminded).toBe(0); // ночью не шлём
    expect((await runAccountJobs(t.appPool, day)).reminded).toBe(1);
    const out = await replies();
    expect(out.at(-1)).toContain('Холодная вода (лицевой счёт 900001)');
    expect((await runAccountJobs(t.appPool, day)).reminded).toBe(0);
  });

  it('сменился телефон в учётной системе — подтверждённая по телефону привязка снимается', async () => {
    await push('/integration/contacts', { full: true, fullEnd: true, cursor: 'c2', items: [
      { accountExternalId: 'a1', payerName: 'Тестов Т. Т.', phones: [{ number: '79000000077', kind: 'mobile' }] },
      { accountExternalId: 'a2', payerName: 'Пробная П. П.', phones: [{ number: '79000000002', kind: 'mobile' }] },
    ] }, '2026-12-11T08:00:00Z');
    expect((await runAccountJobs(t.appPool, new Date('2026-12-21T22:00:00Z'))).revoked).toBe(1);
    expect((await links()).rows.slice(0, 2)).toEqual([
      { status: 'revoked', method: 'phone', reason: 'phone_removed' },
      { status: 'confirmed', method: 'staff', reason: 'phone_mismatch' },
    ]);
    await button('u1', 'acc');
    expect((await replies()).at(-1)).toContain('Чтобы показать долг');
  });

  it('карточка жителя показывает привязку', async () => {
    const a2 = (await t.admin.query(`select id from integration.accounts where org_id = $1 and number = '900002'`, [orgId])).rows[0].id;
    expect((await t.api.call('disp', 'GET', `/accounts/${a2}`)).body.botLink).toBe('confirmed');
  });
});
