// Уведомления входа: «Вход в панель. Это вы?» — на телефоны самого человека; «Новый телефон ждёт подтверждения» —
// тем, кто может подтвердить. Тоже из журнала: одна запись — одно уведомление.
import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { approversOf } from '../../auth/index.ts';
import { recentEntries, type RecentEntry } from '../../journal/index.ts';
import { claim, handledOf, setResult } from '../repo/handled.ts';
import type { Sender } from './fcm.ts';
import { sendTo, type PushLog } from './push.ts';

const ACTIONS = ['auth.login_requested', 'auth.device_pending'];
const WINDOW_MS = 5 * 60_000;

function dataFor(e: RecentEntry, sentAt: Date): Record<string, string> {
  const base = { sentAt: sentAt.toISOString(), personId: e.objectId ?? '' };
  if (e.action === 'auth.login_requested') {
    return { ...base, type: 'login_request', channel: 'login_request', screen: 'login_request', requestId: String(e.details.requestId ?? ''),
      title: 'Вход в панель', body: 'Это вы? Откройте, чтобы ответить', lockText: 'Вход в панель' };
  }
  return { ...base, type: 'device_pending', channel: 'device_pending', screen: 'devices', deviceId: String(e.details.deviceId ?? ''),
    title: 'Новый телефон ждёт подтверждения', body: 'Откройте, чтобы подтвердить', lockText: 'Подтвердите телефон' };
}

export async function runAuthPush(pool: pg.Pool, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  return withOrg(pool, orgId, async (db) => {
    const since = new Date(now.getTime() - WINDOW_MS).toISOString();
    const entries = (await recentEntries(db, ACTIONS, since, 200)).filter((e) => e.objectId);
    const done = await handledOf(db, entries.map((e) => e.id));
    let sent = 0;
    for (const e of entries.filter((x) => !done.has(x.id))) {
      if (!(await claim(db, orgId, e.id))) continue;
      const login = e.action === 'auth.login_requested';
      const to = login ? [e.objectId!] : (await approversOf(db, e.objectId!)).map((a) => a.id);
      const n = to.length ? await sendTo(db, sender, [...new Set(to)], dataFor(e, now), login ? 'login_request' : 'device_pending', log) : 0;
      await setResult(db, e.id, to.length, n);
      sent += n;
    }
    return sent;
  });
}
