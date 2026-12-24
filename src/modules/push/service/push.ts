// Уведомления выводятся из журнала: действие записано в журнал в той же транзакции, значит уведомление уйдёт,
// только если действие состоялось. Фоновая проверка берёт свежие записи (последние полчаса), отмечает каждую
// разобранной (одна запись — одно уведомление, даже при нескольких серверах) и шлёт на живые устройства.
// Старые события после простоя не шлются. «Тихие», закрытые и отменённые задачи не уведомляют.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { apart } from '../../../db/apart.ts';
import { withOrg } from '../../../db/pool.ts';
import { liveSessionIds } from '../../auth/index.ts';
import { recentEntries, type RecentEntry } from '../../journal/index.ts';
import { organizationIds, pushBriefs, type PushBrief } from '../../tasks/index.ts';
import { devicesOf, removeDevices } from '../repo/devices.ts';
import { claim, forgetOld, handledSince, setResult } from '../repo/handled.ts';
import { ACTIONS, deliveryFor, type Delivery } from './audience.ts';
import { REPORT_ACTIONS, reportDeliveries } from './audience-reports.ts';
import { KINDS, pushData } from './kinds.ts';
import type { Sender } from './fcm.ts';
import { runAuthPush } from './auth-push.ts';

const WINDOW_MS = 30 * 60_000;
const BATCH = 200;
const SILENT = new Set(['closed', 'cancelled']);

export interface PushLog {
  warn(message: string): void;
}

export type PersonResult = 'sent' | 'no_device' | 'failed';

interface HowToSend { highPriority: boolean; ttlSeconds: number }

/** Отправить на все живые телефоны людей. Возвращает, сколько ушло и сколько было куда слать. */
async function sendAll(db: PoolClient, sender: Sender, people: string[], data: Record<string, string>, how: HowToSend, log: PushLog) {
  const devices = await devicesOf(db, people);
  const live = await liveSessionIds(db, devices.map((d) => d.sessionId));
  const dead = devices.filter((d) => !live.has(d.sessionId)).map((d) => d.id);
  let sent = 0;
  let failed = 0;
  for (const device of devices.filter((d) => live.has(d.sessionId))) {
    try {
      const r = await sender.send({ token: device.token, data, highPriority: how.highPriority, ttlSeconds: how.ttlSeconds });
      if (r.ok) sent++;
      else if (r.dead) dead.push(device.id);
      else {
        failed++;
        log.warn(`push: отказ FCM ${r.status ?? ''} ${r.code ?? ''}`); // без ключа устройства и содержимого
      }
    } catch (err) {
      failed++;
      log.warn(`push: ошибка отправки ${(err as Error).name}`);
    }
  }
  await removeDevices(db, dead);
  return { sent, failed };
}

/** Одному человеку, с ответом для повтора: не ушло из-за сбоя — failed, живого телефона нет — no_device. */
export async function sendToPerson(db: PoolClient, sender: Sender, personId: string, data: Record<string, string>, how: HowToSend, log: PushLog): Promise<PersonResult> {
  const r = await sendAll(db, sender, [personId], data, how, log);
  if (r.sent) return 'sent';
  return r.failed ? 'failed' : 'no_device';
}

export async function sendTo(db: PoolClient, sender: Sender, people: string[], data: Record<string, string>, kind: keyof typeof KINDS, log: PushLog) {
  return (await sendAll(db, sender, people, data, KINDS[kind], log)).sent;
}

/**
 * Записи журнала по одной, каждая своей короткой транзакцией: ошибка ядра или его остановка посреди работы не повторит уже ушедшие
 * уведомления и не остановит остальные. Отметка «разобрано» остаётся, даже если ядро на записи ошиблось.
 */
export async function eachOnce(pool: pg.Pool, orgId: string, entries: RecentEntry[], work: (db: PoolClient, e: RecentEntry) => Promise<number>): Promise<number> {
  let sent = 0;
  for (const e of entries) {
    await withOrg(pool, orgId, async (db) => {
      if (!(await claim(db, orgId, e.id))) return;
      await apart(db, `уведомление по записи ${e.id}`, async () => { sent += await work(db, e); });
    });
  }
  return sent;
}

async function handle(db: PoolClient, e: RecentEntry, task: PushBrief | undefined, sender: Sender, log: PushLog) {
  // Отзыв предложения убирает уведомление с телефона — нужен и по уже закрытой заявке.
  // Отчёт важен и по закрытой, и по отменённой заявке: он как раз пришёл после этого.
  const report = REPORT_ACTIONS.includes(e.action);
  if (!task || task.quiet || (!report && e.action !== 'tasks.offers_closed' && SILENT.has(task.status))) return 0;
  const deliveries = report ? await reportDeliveries(db, e, task) : [await deliveryFor(db, e, task)].filter((d): d is Delivery => !!d);
  const reportId = report ? String(e.details.reportId) : undefined;
  let sent = 0;
  let people = 0;
  for (const d of deliveries) {
    const to = [...new Set(d.to)].filter((p) => p !== e.actorId);
    if (to.length === 0) continue;
    people += to.length;
    sent += await sendTo(db, sender, to, pushData(d.kind, task, undefined, reportId), d.kind, log);
  }
  if (people) await setResult(db, e.id, people, sent);
  return sent;
}

async function runForOrg(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  const { todo, tasks } = await withOrg(pool, orgId, async (db) => {
    await forgetOld(db);
    const since = new Date(now.getTime() - WINDOW_MS).toISOString();
    // Разобранные исключает сама выборка: иначе после тысячи событий за полчаса новые в неё не попадали бы.
    const entries = (await recentEntries(db, [...ACTIONS, ...REPORT_ACTIONS], since, BATCH, await handledSince(db, since))).filter((e) => e.objectId);
    return { todo: entries, tasks: await pushBriefs(db, [...new Set(entries.map((e) => e.objectId!))]) };
  });
  return eachOnce(pool, orgId, todo, (db, e) => handle(db, e, tasks.get(e.objectId!), sender, log));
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
