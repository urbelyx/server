// Уведомления выводятся из журнала: действие записано в журнал в той же транзакции, значит уведомление уйдёт,
// только если действие состоялось. Фоновая проверка берёт свежие записи (последние полчаса), отмечает каждую
// разобранной (одна запись — одно уведомление, даже при нескольких серверах) и шлёт на живые устройства.
// Старые события после простоя не шлются. «Тихие», закрытые и отменённые задачи не уведомляют.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { liveSessionIds } from '../../auth/index.ts';
import { recentEntries, type RecentEntry } from '../../journal/index.ts';
import { organizationIds, pushBriefs, type PushBrief } from '../../tasks/index.ts';
import { devicesOf, removeDevices } from '../repo/devices.ts';
import { claim, forgetOld, handledOf, setResult } from '../repo/handled.ts';
import { ACTIONS, deliveryFor } from './audience.ts';
import { KINDS, pushData } from './kinds.ts';
import type { Sender } from './fcm.ts';
import { runAuthPush } from './auth-push.ts';

const WINDOW_MS = 30 * 60_000;
const BATCH = 200;
const SILENT = new Set(['closed', 'cancelled']);

export interface PushLog {
  warn(message: string): void;
}

export async function sendTo(db: PoolClient, sender: Sender, people: string[], data: Record<string, string>, kind: keyof typeof KINDS, log: PushLog) {
  const devices = await devicesOf(db, people);
  const live = await liveSessionIds(db, devices.map((d) => d.sessionId));
  const dead = devices.filter((d) => !live.has(d.sessionId)).map((d) => d.id);
  let sent = 0;
  for (const device of devices.filter((d) => live.has(d.sessionId))) {
    try {
      const r = await sender.send({ token: device.token, data, highPriority: KINDS[kind].highPriority, ttlSeconds: KINDS[kind].ttlSeconds });
      if (r.ok) sent++;
      else if (r.dead) dead.push(device.id);
      else log.warn(`push: отказ FCM ${r.status ?? ''} ${r.code ?? ''}`); // без ключа устройства и содержимого
    } catch (err) {
      log.warn(`push: ошибка отправки ${(err as Error).name}`);
    }
  }
  await removeDevices(db, dead);
  return sent;
}

async function handle(db: PoolClient, orgId: string, e: RecentEntry, task: PushBrief | undefined, sender: Sender, log: PushLog) {
  if (!(await claim(db, orgId, e.id))) return 0;
  // Отзыв предложения убирает уведомление с телефона — нужен и по уже закрытой заявке.
  if (!task || task.quiet || (SILENT.has(task.status) && e.action !== 'tasks.offers_closed')) return 0;
  const delivery = await deliveryFor(db, e, task);
  const to = [...new Set(delivery?.to ?? [])].filter((p) => p !== e.actorId);
  if (!delivery || to.length === 0) return 0;
  const sent = await sendTo(db, sender, to, pushData(delivery.kind, task, delivery.level, new Date(), delivery.title), delivery.kind, log);
  await setResult(db, e.id, to.length, sent);
  return sent;
}

async function runForOrg(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  return withOrg(pool, orgId, async (db) => {
    const since = new Date(now.getTime() - WINDOW_MS).toISOString();
    const entries = (await recentEntries(db, ACTIONS, since, BATCH * 5)).filter((e) => e.objectId);
    const done = await handledOf(db, entries.map((e) => e.id));
    const todo = entries.filter((e) => !done.has(e.id)).slice(0, BATCH);
    const tasks = await pushBriefs(db, [...new Set(todo.map((e) => e.objectId!))]);
    let sent = 0;
    for (const e of todo) sent += await handle(db, orgId, e, tasks.get(e.objectId!), sender, log);
    await forgetOld(db);
    return sent;
  });
}

/** Разобрать свежие события всех организаций. Без отправителя (уведомления выключены) ничего не делает. */
export async function runPush(pool: pg.Pool, sender: Sender | null, log: PushLog = console, now = new Date()): Promise<number> {
  if (!sender) return 0;
  let sent = 0;
  for (const orgId of await organizationIds(pool)) {
    sent += await runForOrg(pool, orgId, sender, log, now);
    sent += await runAuthPush(pool, orgId, sender, log, now);
  }
  return sent;
}
