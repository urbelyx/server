// Уведомления выводятся из журнала: действие записано в журнал в той же транзакции, значит уведомление уйдёт,
// только если действие состоялось. Фоновая проверка берёт свежие записи (последние полчаса), отмечает каждую
// разобранной (одна запись — одно уведомление, даже при нескольких серверах) и шлёт на живые устройства.
// Старые события после простоя не шлются. «Тихие», закрытые и отменённые задачи не уведомляют.
// Не ушло из-за сбоя Firebase или интернета — запись остаётся неразобранной, и её пробуют снова (unsent.ts).
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { apart } from '../../../db/apart.ts';
import { withOrg } from '../../../db/pool.ts';
import { liveSessionIds } from '../../auth/index.ts';
import { recentEntries, type RecentEntry } from '../../journal/index.ts';
import { organizationIds, pushBriefs, type PushBrief } from '../../tasks/index.ts';
import { devicesOf, removeDevices, type Device } from '../repo/devices.ts';
import { claim, forgetOld, handledSince, release, setResult } from '../repo/handled.ts';
import { ACTIONS, deliveryFor, type Delivery } from './audience.ts';
import { REPORT_ACTIONS, reportDeliveries } from './audience-reports.ts';
import { KINDS, pushData } from './kinds.ts';
import { RETRY_SEC, type Sender, type SendResult } from './fcm.ts';
import { runAuthPush } from './auth-push.ts';
import { due, later, reached, settled } from './unsent.ts';

const WINDOW_MS = 30 * 60_000;
const BATCH = 200;
const SILENT = new Set(['closed', 'cancelled']);

export interface PushLog {
  warn(message: string): void;
}

/** down — Firebase не отвечает вовсе: остальным в этот проход не дойдёт тоже. */
export type PersonResult = 'sent' | 'no_device' | 'failed' | 'down';

interface HowToSend { highPriority: boolean; ttlSeconds: number }

/** Что вышло с отправкой. */
export interface Sent {
  sent: number;
  failed: number;
  /** Не ушло из-за сбоя, повтор поможет: не раньше чем через столько секунд. */
  wait: number;
  /** Firebase не отвечает вовсе: слать остальным в этот проход незачем, на каждом ждали бы по 10 секунд. */
  down: boolean;
}

export const nothing = (): Sent => ({ sent: 0, failed: 0, wait: 0, down: false });

async function sendOne(sender: Sender, m: Parameters<Sender['send']>[0], log: PushLog): Promise<SendResult & { down?: boolean }> {
  try {
    const r = await sender.send(m);
    if (!r.ok && !r.dead) log.warn(`push: отказ FCM ${r.status ?? ''} ${r.code ?? ''}`); // без ключа устройства и содержимого
    return r;
  } catch (err) {
    log.warn(`push: ошибка отправки ${(err as Error).message}`);
    return { ok: false, wait: RETRY_SEC, down: true };
  }
}

/** Живые телефоны людей; остальные — от закрытых входов, их пора убрать. */
async function phonesOf(db: PoolClient, people: string[]): Promise<{ phones: Device[]; dead: string[] }> {
  const devices = await devicesOf(db, people);
  const live = await liveSessionIds(db, devices.map((d) => d.sessionId));
  return { phones: devices.filter((d) => live.has(d.sessionId)), dead: devices.filter((d) => !live.has(d.sessionId)).map((d) => d.id) };
}

/** Сама отправка, без базы. got — телефоны, на которые это уже ушло: их пропускаем, новые дописываем. dead — сюда же ключи, которые больше не действуют. */
async function sendEach(sender: Sender, phones: Device[], data: Record<string, string>, how: HowToSend, log: PushLog, dead: string[], got: Set<string>): Promise<Sent> {
  const total = nothing();
  for (const device of phones.filter((d) => !got.has(d.id))) {
    const r = await sendOne(sender, { token: device.token, data, highPriority: how.highPriority, ttlSeconds: how.ttlSeconds }, log);
    if (r.dead) dead.push(device.id);
    else if (!r.ok) total.failed++;
    else {
      total.sent++;
      got.add(device.id);
    }
    total.wait = Math.max(total.wait, r.wait ?? 0);
    total.down = r.down === true;
    if (total.down) break;
  }
  return total;
}

/** Отправить на все живые телефоны людей. */
async function sendAll(db: PoolClient, sender: Sender, people: string[], data: Record<string, string>, how: HowToSend, log: PushLog, got = new Set<string>()): Promise<Sent> {
  const { phones, dead } = await phonesOf(db, people);
  const total = await sendEach(sender, phones, data, how, log, dead, got);
  await removeDevices(db, dead);
  return total;
}

function resultOf(r: Sent): PersonResult {
  if (r.sent) return 'sent';
  if (r.down) return 'down';
  return r.failed ? 'failed' : 'no_device';
}

/** Одному человеку, с ответом для повтора: не ушло из-за сбоя — failed или down, живого телефона нет — no_device. */
export const sendToPerson = async (db: PoolClient, sender: Sender, personId: string, data: Record<string, string>, how: HowToSend, log: PushLog): Promise<PersonResult> =>
  resultOf(await sendAll(db, sender, [personId], data, how, log));

/** Нескольким по очереди. Firebase замолчал — остальным не шлём: на каждом ждали бы по 10 секунд. */
export async function sendToPeople(db: PoolClient, sender: Sender, people: string[], data: Record<string, string>, how: HowToSend, log: PushLog) {
  let sent = 0;
  let failed = false;
  for (const id of people) {
    const r = await sendToPerson(db, sender, id, data, how, log);
    if (r === 'sent') sent++;
    if (r === 'down') return { sent, failed: true };
    if (r === 'failed') failed = true;
  }
  return { sent, failed };
}

/**
 * То же одному человеку, но пока ждём Firebase, подключение к базе свободно: их всего десять на всё ядро.
 * done — записать итог вместе с уборкой мёртвых ключей.
 */
export async function sendApart(
  pool: pg.Pool, orgId: string, sender: Sender, m: { personId: string; data: Record<string, string>; how: HowToSend }, log: PushLog, done: (db: PoolClient, r: PersonResult) => Promise<void>,
): Promise<PersonResult> {
  const { phones, dead } = await withOrg(pool, orgId, (db) => phonesOf(db, [m.personId]));
  const r = resultOf(await sendEach(sender, phones, m.data, m.how, log, dead, new Set()));
  await withOrg(pool, orgId, async (db) => {
    await removeDevices(db, dead);
    await done(db, r);
  });
  return r;
}

export const sendTo = (db: PoolClient, sender: Sender, people: string[], data: Record<string, string>, kind: keyof typeof KINDS, log: PushLog, got: Set<string>) =>
  sendAll(db, sender, people, data, KINDS[kind], log, got);

/**
 * Записи журнала по одной, каждая своей короткой транзакцией: ошибка ядра или его остановка посреди работы не повторит уже ушедшие
 * уведомления и не остановит остальные. Отметка «разобрано» остаётся, даже если ядро на записи ошиблось, и снимается,
 * только если уведомление не ушло из-за сбоя связи.
 */
export async function eachOnce(
  pool: pg.Pool, orgId: string, entries: RecentEntry[], now: Date, work: (db: PoolClient, e: RecentEntry, got: Set<string>) => Promise<Sent>,
): Promise<number> {
  let sent = 0;
  for (const e of due(entries, now, WINDOW_MS)) {
    const got = reached(e);
    const r = await withOrg(pool, orgId, async (db) => {
      let result = nothing();
      if (!(await claim(db, orgId, e.id))) return result;
      await apart(db, `уведомление по записи ${e.id}`, async () => { result = await work(db, e, got); });
      if (result.wait) await release(db, e.id);
      return result;
    });
    sent += r.sent;
    if (r.wait) later(e, now, r.wait);
    else settled(e);
    if (r.down) break;
  }
  return sent;
}

async function handle(db: PoolClient, e: RecentEntry, task: PushBrief | undefined, sender: Sender, log: PushLog, got: Set<string>): Promise<Sent> {
  const total = nothing();
  // Отзыв предложения убирает уведомление с телефона — нужен и по уже закрытой заявке.
  // Отчёт важен и по закрытой, и по отменённой заявке: он как раз пришёл после этого.
  const report = REPORT_ACTIONS.includes(e.action);
  if (!task || task.quiet || (!report && e.action !== 'tasks.offers_closed' && SILENT.has(task.status))) return total;
  const deliveries = report ? await reportDeliveries(db, e, task) : [await deliveryFor(db, e, task)].filter((d): d is Delivery => !!d);
  const reportId = report ? String(e.details.reportId) : undefined;
  let people = 0;
  for (const d of deliveries) {
    const to = [...new Set(d.to)].filter((p) => p !== e.actorId);
    if (to.length === 0) continue;
    people += to.length;
    const r = await sendTo(db, sender, to, pushData(d.kind, task, undefined, reportId), d.kind, log, got);
    total.sent += r.sent;
    total.wait = Math.max(total.wait, r.wait);
    total.down = r.down;
    if (r.down) break;
  }
  if (people) await setResult(db, e.id, people, got.size);
  return total;
}

async function runForOrg(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  const { todo, tasks } = await withOrg(pool, orgId, async (db) => {
    await forgetOld(db);
    const since = new Date(now.getTime() - WINDOW_MS).toISOString();
    // Разобранные исключает сама выборка: иначе после тысячи событий за полчаса новые в неё не попадали бы.
    const entries = (await recentEntries(db, [...ACTIONS, ...REPORT_ACTIONS], since, BATCH, await handledSince(db, since))).filter((e) => e.objectId);
    return { todo: entries, tasks: await pushBriefs(db, [...new Set(entries.map((e) => e.objectId!))]) };
  });
  return eachOnce(pool, orgId, todo, now, (db, e, got) => handle(db, e, tasks.get(e.objectId!), sender, log, got));
}

/** Свежие события одной организации. */
export const runPushFor = async (pool: pg.Pool, orgId: string, sender: Sender, log: PushLog = console, now = new Date()): Promise<number> =>
  (await runForOrg(pool, orgId, sender, log, now)) + (await runAuthPush(pool, orgId, sender, log, now));

/** Разобрать свежие события всех организаций. Без отправителя (уведомления выключены) ничего не делает. */
export async function runPush(pool: pg.Pool, sender: Sender | null, log: PushLog = console, now = new Date()): Promise<number> {
  if (!sender) return 0;
  let sent = 0;
  for (const orgId of await organizationIds(pool)) {
    sent += await runPushFor(pool, orgId, sender, log, now);
  }
  return sent;
}
