// Расход ИИ: предел на сутки, вписанный остаток, предупреждение администратору один раз. Данные выдуманные.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { issueAgentKey } from '../../auth/index.ts';
import type { Sender } from '../../push/index.ts';
import { seedOrg, setupDb, url, type TestDb } from '../../../testing/db.ts';
import { withOrg } from '../../../db/pool.ts';
import { HINTS_SHARE, mayAsk } from '../service/ai-budget.ts';
import { ONE_PERSON_A_DAY } from '../service/assist.ts';
import { runAiWarnings } from '../service/ai-warn.ts';

let t: TestDb;
let orgId: string;
let ai: string;
let bot: string;
let n = 0;
const sent: Record<string, string>[] = [];
let works = true;
const sender: Sender = { send: async (m) => { if (!works) return { ok: false, wait: 10 }; sent.push(m.data); return { ok: true }; } } as Sender;
const noon = new Date(new Date().toISOString().slice(0, 10) + 'T07:00:00Z');
const warn = (at = noon) => runAiWarnings(t.appPool, sender, { warn: () => undefined }, at);
const status = async () => (await t.api.call('admin', 'GET', '/ai/status')).body;
const budget = (body: object) => t.api.call('admin', 'PATCH', '/ai/budget', body);
const usage = (body: object) => t.api.raw('POST', '/ai/usage', body, ai);
/** Каждый раз новый житель: разбор первого сообщения не зависит от прежнего разговора. */
async function write(text: string, who = String(++n)) {
  await t.api.raw('POST', '/channel/events', { eventId: `b${who}-${++n}`, channel: 'max', kind: 'message', chat: { id: `budget-${who}`, kind: 'dialog' }, sender: { id: `b${who}`, name: 'Тест' }, sentAt: new Date().toISOString(), text }, bot);
  await t.admin.query(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null and not (state ? 'ai')`, [orgId]);
  await t.api.raw('GET', '/channel/outbox?wait=0', undefined, bot);
  return (await t.api.raw('GET', '/ai/requests?wait=0', undefined, ai)).body.items as { id: string }[];
}

beforeAll(async () => {
  if (!url) return;
  t = await setupDb();
  orgId = await seedOrg(t, 'Тест расхода ИИ');
  ai = (await issueAgentKey(t.appPool, orgId, 'помощник', 'assistant')).token;
  bot = (await issueAgentKey(t.appPool, orgId, 'бот', 'messenger')).token;
  await t.api.call('admin', 'PATCH', '/settings', { residentAi: true });
  expect((await t.api.call('admin', 'PUT', '/me/device', { provider: 'fcm', token: 'ai-budget-token-aaaaaaaaaaaaaaaa' })).status).toBeLessThan(300);
});
afterAll(async () => t?.close());
beforeEach(async () => {
  if (!url) return;
  sent.length = 0;
  works = true;
  for (const table of ['ai_calls', 'ai_requests', 'ai_budget']) await t.admin.query(`delete from channel.${table} where org_id = $1`, [orgId]);
});

describe.skipIf(!url)('расход ИИ', () => {
  it('остаток не вписан — расход виден, заранее не предупреждаем; вписан — считаем от этого времени по цене модели', async () => {
    await usage({ ok: true, inputTokens: 900, outputTokens: 100 });
    expect((await status()).spend).toMatchObject({ todayTokens: 300, dailyTokens: 1000000, limited: false, leftTokens: null, low: false });
    const s = (await budget({ balanceTokens: 10_000, tokenRate: 0.5 })).body.spend;
    expect(s).toMatchObject({ todayTokens: 500, balanceTokens: 10_000, leftTokens: 10_000, tokenRate: 0.5, dailyTokens: 1000000 });
    await usage({ ok: true, inputTokens: 1000, outputTokens: 0 });
    expect((await status()).spend).toMatchObject({ todayTokens: 1000, leftTokens: 9500 });
    expect((await budget({ balanceTokens: null })).body.spend).toMatchObject({ balanceTokens: null, balanceAt: null, leftTokens: null });
  });

  it('предел на сутки: после него запросов нет, бот отвечает по правилам; вчерашнее не считается', async () => {
    await budget({ dailyTokens: 1000, tokenRate: 1 });
    await t.admin.query(`insert into channel.ai_calls (org_id, at, purpose, input_tokens) values ($1, now() - interval '25 hours', 'house', 5000)`, [orgId]);
    const [asked] = await write('у нас батарея булькает и шипит');
    expect(asked).toBeTruthy();
    const answer = { ok: true, result: { intent: 'other', problem: null, hazard: false, reference: null, confidence: 0.5 }, inputTokens: 950, outputTokens: 60 };
    await t.api.raw('POST', `/ai/requests/${asked!.id}/answer`, answer, ai);
    await t.api.raw('POST', `/ai/requests/${asked!.id}/answer`, answer, ai);
    expect((await status()).spend).toMatchObject({ todayTokens: 1010, limited: true });
    expect(await write('трубы гудят ночью')).toHaveLength(0);
    await budget({ dailyTokens: 5000 });
    expect(await write('а ещё стены в плесени')).toHaveLength(1);
  });
});

describe.skipIf(!url)('расход ИИ на одного жителя', () => {
  it('после предела за сутки ему отвечают правила, остальным ИИ отвечает; вчерашнее не считается', async () => {
    expect(await write('у нас батарея булькает и шипит', 'many')).toHaveLength(1);
    const more = (count: number, ago: string) => t.admin.query(
      `insert into channel.ai_requests (org_id, dialog_id, batch, text, status, created_at, deadline_at, answered_at)
       select org_id, id, 1, 'x', 'answered', now() - $3::interval, now(), now() from channel.dialogs, generate_series(1, $2) where org_id = $1 and chat_id = 'budget-many'`, [orgId, count, ago]);
    /** Разговор с начала: прежний запрос помощнику его не держит. */
    const again = (text: string) => t.admin.query(`update channel.dialogs set state = '{}', pending = '{}', process_after = null where org_id = $1 and chat_id = 'budget-many'`, [orgId]).then(() => write(text, 'many'));
    await more(500, '25 hours');
    await more(ONE_PERSON_A_DAY - 2, '1 hour');
    expect(await again('трубы гудят ночью')).toHaveLength(1);
    expect(await again('стены в плесени')).toHaveLength(0);
    expect(await write('трубы гудят ночью', 'other')).toHaveLength(1);
  });
});

describe.skipIf(!url)('предупреждения о расходе ИИ', () => {
  it('лимит подходит к концу — один раз на телефон, второй раз у самого конца; ночью и при сбое отправки ждём', async () => {
    await budget({ balanceTokens: 10_000, tokenRate: 1 });
    await usage({ ok: true, inputTokens: 100 });
    expect(await warn()).toBe(0);
    await usage({ ok: true, inputTokens: 8500 });
    expect(await warn(new Date(noon.getTime() + 12 * 3600_000))).toBe(0);
    works = false;
    expect(await warn()).toBe(0);
    works = true;
    expect(await warn()).toBe(1);
    expect(sent[0]).toMatchObject({ title: 'Лимит ИИ заканчивается', screen: 'home' });
    expect(await warn()).toBe(0);
    await usage({ ok: true, inputTokens: 1200 });
    expect(await warn()).toBe(1);
  });

  it('половина предела: подсказки остановлены, жителям ИИ отвечает; администратор узнаёт один раз, весь предел — отдельный повод', async () => {
    await t.api.call('admin', 'PATCH', '/settings', { aiSuggestions: true });
    await budget({ dailyTokens: 1000, tokenRate: 1 });
    const hints = async () => (await withOrg(t.appPool, orgId, (db) => mayAsk(db, HINTS_SHARE)));
    await usage({ ok: true, inputTokens: 499 });
    expect([await hints(), await warn()]).toEqual([true, 0]);
    await usage({ ok: true, inputTokens: 1 });
    expect([await hints(), await warn(), await warn()]).toEqual([false, 1, 0]);
    expect(await write('у нас батарея булькает и шипит')).toHaveLength(1);
    await usage({ ok: true, inputTokens: 500 });
    expect(await warn()).toBe(1);
    expect(sent.map((x) => x.title)).toEqual(['Большой расход ИИ за день', 'ИИ на сегодня остановлен']);
  });
});

describe.skipIf(!url)('остаток и отказ ИИ-сервиса', () => {
  it('остаток сообщает сам сервис: верим меньшему, напоминаем раз в день; старше суток не считаем', async () => {
    const said = (tokens: number) => t.api.raw('POST', '/ai/balance', { tokens }, ai);
    expect((await said(99_490_916)).status).toBe(204);
    expect((await status()).spend).toMatchObject({ serviceTokens: 99_490_916, leftTokens: 99_490_916, balanceTokens: null, low: false });
    expect(await warn()).toBe(0);
    await budget({ balanceTokens: 700_000 });
    expect((await status()).spend).toMatchObject({ leftTokens: 700_000, low: false });
    await budget({ dailyTokens: 200_000 });
    await said(500_000);
    expect((await status()).spend).toMatchObject({ leftTokens: 500_000, low: true });
    expect(await warn()).toBe(1);
    expect(await warn()).toBe(0);
    await t.admin.query(`update channel.ai_budget set service_at = now() - interval '2 days' where org_id = $1`, [orgId]);
    expect((await status()).spend).toMatchObject({ serviceTokens: null, leftTokens: 700_000, low: false });
    expect((await t.api.call('admin', 'POST', '/ai/balance', { tokens: 1 })).status).toBe(403);
  });

  it('сервис отказал из-за лимита по заявке — видно в состоянии и уходит на телефон; нет связи — на телефон не шлём', async () => {
    for (let i = 0; i < 3; i++) await usage({ ok: false, error: 'timeout' });
    expect(await status()).toMatchObject({ state: 'failing', reason: 'network' });
    expect(await warn()).toBe(0);
    await usage({ ok: false, error: 'quota' });
    expect(await status()).toMatchObject({ state: 'failing', reason: 'quota' });
    expect(await warn()).toBe(1);
    expect(sent[0]!.body).toContain('кончился лимит');
    expect(await warn()).toBe(0);
  });

  it('помощник расход сообщает, но настроек не меняет; пустая и неверная правка не проходят', async () => {
    expect((await t.api.raw('PATCH', '/ai/budget', { dailyTokens: 5000 }, ai)).status).toBe(403);
    expect((await t.api.call('admin', 'POST', '/ai/usage', { ok: true })).status).toBe(403);
    expect((await budget({})).status).toBe(400);
    expect((await budget({ dailyTokens: 10 })).status).toBe(400);
  });
});
