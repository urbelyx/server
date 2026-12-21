// Фоновые работы по счетам жителей (раз в час):
// 1) снять подтверждённые привязки, у которых в учётной системе сменился плательщик или пропал телефон проверки;
// 2) напомнить о поверке — только при обеих галочках (residentAccounts и meterReminders), только подтверждённым
//    привязкам, один раз на прибор и срок, днём.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { organizationIds } from '../../tasks/index.ts';
import { decide, staleLinks } from '../repo/account-links.ts';
import { dueMeters, markReminded, type DueMeter } from '../repo/meter-reminders.ts';
import { enqueue } from '../repo/outbox.ts';
import { B, reply } from './replies.ts';
import type { Reply } from './types.ts';

export const REMIND_DAYS = 30;
/** Часы отправки по UTC (по умолчанию 05–13 UTC = 10–18 по времени Сибая). */
const HOURS = (process.env.REMINDER_HOURS_UTC ?? '5-13').split('-').map(Number) as [number, number];

const ru = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

export function reminderText(items: DueMeter[]): Reply {
  const lines = items.map((m) => `• ${m.service} (лицевой счёт ${m.number}) — до ${ru(m.dueOn)}`);
  return reply(
    ['Подходит срок поверки счётчиков:', ...lines,
      'После этой даты счётчик считается неисправным, и начисления пойдут не по его показаниям. Запишитесь на поверку заранее.'].join('\n'),
    [B.menu],
  );
}

export async function revokeStale(db: PoolClient): Promise<number> {
  let n = 0;
  for (const s of await staleLinks(db)) if (await decide(db, s.id, ['confirmed'], { status: 'revoked', reason: s.reason })) n += 1;
  return n;
}

export async function sendReminders(db: PoolClient, orgId: string): Promise<number> {
  const s = await getOrgSettings(db);
  if (!s.residentAccounts || !s.meterReminders) return 0;
  const byChat = new Map<string, DueMeter[]>();
  for (const m of await dueMeters(db, REMIND_DAYS)) {
    if (!(await markReminded(db, orgId, m))) continue;
    const key = `${m.channel}\u0000${m.chatId}`;
    byChat.set(key, [...(byChat.get(key) ?? []), m]);
  }
  for (const items of byChat.values()) await enqueue(db, orgId, items[0]!.channel, items[0]!.chatId, [reminderText(items)]);
  return byChat.size;
}

export async function runAccountJobs(pool: pg.Pool, now = new Date()): Promise<{ revoked: number; reminded: number }> {
  const daytime = now.getUTCHours() >= HOURS[0] && now.getUTCHours() < HOURS[1];
  let revoked = 0;
  let reminded = 0;
  for (const orgId of await organizationIds(pool)) {
    await withOrg(pool, orgId, async (db) => {
      revoked += await revokeStale(db);
      if (daytime) reminded += await sendReminders(db, orgId);
    });
  }
  return { revoked, reminded };
}
