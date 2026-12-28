// Уведомления входа: «Вход в панель. Это вы?» — на телефоны самого человека; «Новый телефон ждёт подтверждения» —
// тем, кто может подтвердить. Тоже из журнала: одна запись — одно уведомление.
import type pg from 'pg';
import { brandName } from '../../../brand.ts';
import { withOrg } from '../../../db/pool.ts';
import { approversOf } from '../../auth/index.ts';
import { recentEntries, type RecentEntry } from '../../journal/index.ts';
import { handledOf, setResult } from '../repo/handled.ts';
import type { Sender } from './fcm.ts';
import { KINDS } from './kinds.ts';
import { eachOnce, nothing, sendTo, type PushLog } from './push.ts';

const ACTIONS = ['auth.login_requested', 'auth.device_pending', 'people.push_test'];
const WINDOW_MS = 5 * 60_000;

/** Вопрос «Это вы?» живёт две минуты: позже отвечать уже не на что. */
const expired = (e: RecentEntry, now: Date) => e.action === 'auth.login_requested' && new Date(e.at).getTime() < now.getTime() - KINDS.login_request.ttlSeconds * 1000;

function dataFor(e: RecentEntry, sentAt: Date): Record<string, string> {
  const base = { sentAt: sentAt.toISOString(), personId: e.objectId ?? '' };
  if (e.action === 'auth.login_requested') {
    return { ...base, type: 'login_request', channel: 'login_request', screen: 'login_request', requestId: String(e.details.requestId ?? ''),
      title: 'Вход в панель', body: 'Это вы? Откройте, чтобы ответить', lockText: 'Вход в панель' };
  }
  if (e.action === 'people.push_test') {
    return { ...base, type: 'push_test', channel: 'device_pending', screen: 'home',
      title: 'Проверка связи', body: `Уведомления программы «${brandName()}» до вас доходят. Отвечать не нужно`, lockText: 'Проверка связи' };
  }
  return { ...base, type: 'device_pending', channel: 'device_pending', screen: 'devices', deviceId: String(e.details.deviceId ?? ''),
    title: 'Новый телефон ждёт подтверждения', body: 'Откройте, чтобы подтвердить', lockText: 'Подтвердите телефон' };
}

export async function runAuthPush(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  const todo = await withOrg(pool, orgId, async (db) => {
    const entries = (await recentEntries(db, ACTIONS, new Date(now.getTime() - WINDOW_MS).toISOString(), 200)).filter((e) => e.objectId);
    const done = await handledOf(db, entries.map((e) => e.id));
    return entries.filter((e) => !done.has(e.id) && !expired(e, now));
  });
  return eachOnce(pool, orgId, todo, now, async (db, e, got) => {
    const self = e.action !== 'auth.device_pending';
    const to = self ? [e.objectId!] : (await approversOf(db, e.objectId!)).map((a) => a.id);
    const kind = e.action === 'auth.login_requested' ? 'login_request' : 'device_pending';
    const r = to.length ? await sendTo(db, sender, [...new Set(to)], dataFor(e, now), kind, log, got) : nothing();
    await setResult(db, e.id, to.length, got.size);
    return r;
  });
}
