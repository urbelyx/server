// Предупреждения администратору на телефон: лимит подходит к концу, предел на сегодня исчерпан, сервис встал (лимит, ключ, отказ).
// Каждый повод — один раз: ключ повода записан в журнале. Не срочно: жителям отвечают правила, поэтому только днём.
// Нет связи — не шлём: без интернета уведомление всё равно не уйдёт, об этом говорит строка в панели.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { record } from '../../journal/index.ts';
import { peopleWithRole } from '../../people/index.ts';
import { sendToPerson, type PushLog, type Sender } from '../../push/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { organizationIds } from '../../tasks/index.ts';
import { claimWarning } from '../repo/ai-warnings.ts';
import { HINTS_SHARE } from './ai-budget.ts';
import { aiStatus, type AiStatus } from './ai-status.ts';

const FROM_HOUR = 9;
const TO_HOUR = 20;
const HEAD: Partial<Record<string, string>> = { quota: 'кончился лимит', auth: 'ключ не принят', refused: 'сервис отклоняет запросы' };

export interface Warning {
  key: string;
  title: string;
  body: string;
}

const days = (n: number | null) => (n === null ? '' : n === 0 ? ', хватит меньше чем на день' : n === 1 ? ', хватит примерно на день' : `, хватит на столько дней: ${n}`);

/** Самый важный повод сейчас. day — местная дата. */
export function warningOf(s: AiStatus, day: string): Warning | null {
  const w = s.spend;
  if (s.state === 'failing' && HEAD[s.reason!]) {
    return { key: `failing:${s.reason}:${s.since?.toISOString()}`, title: 'ИИ-сервис не отвечает', body: `Причина: ${HEAD[s.reason!]}. Бот отвечает по своим правилам` };
  }
  if (w.low) {
    // По вписанному остатку — второй раз, когда осталось совсем мало: первое могли не заметить. По ответу сервиса — раз в день, пока не пополнят.
    const written = w.balanceAt && `${w.leftTokens! <= w.balanceTokens! / 20 ? 'last' : 'first'}:${w.balanceAt.toISOString()}`;
    return { key: `low:${w.leftTokens === w.serviceTokens || !written ? day : written}`, title: 'Лимит ИИ заканчивается', body: `Осталось около ${w.leftTokens!.toLocaleString('ru-RU')} токенов${days(w.daysLeft)}` };
  }
  if (w.limited) return { key: `day:${day}`, title: 'ИИ на сегодня остановлен', body: 'Исчерпан предел расхода на сутки. До полуночи бот отвечает по своим правилам' };
  if (w.todayTokens >= w.dailyTokens * HINTS_SHARE) return { key: `half:${day}`, title: 'Большой расход ИИ за день', body: 'Потрачена половина суточного предела. Подсказки в заявках остановлены до полуночи, жителям ИИ отвечает' };
  return null;
}

/** После сбоя отправки — не раньше следующего прохода: запись о поводе не остаётся. */
async function warnOrg(db: PoolClient, orgId: string, sender: Sender, log: PushLog, now: Date): Promise<number> {
  const s = await aiStatus(db);
  if (s.state === 'off') return 0;
  const zone = (await getOrgSettings(db)).botHours.timezone;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const w = warningOf(s, new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now));
  if (!w || hour < FROM_HOUR || hour >= TO_HOUR || !(await claimWarning(db, orgId, w.key))) return 0;
  const data = { type: 'ai_budget', channel: 'escalated', screen: 'home', title: w.title, body: w.body, lockText: w.title, sentAt: now.toISOString() };
  const results = [];
  for (const p of await peopleWithRole(db, 'admin')) results.push(await sendToPerson(db, sender, p.id, data, { highPriority: false, ttlSeconds: 12 * 3600 }, log));
  const sent = results.filter((r) => r === 'sent').length;
  if (!sent && results.includes('failed')) return 0;
  await record(db, { orgId, actorId: null, action: 'ai.warned', objectType: 'organization', objectId: orgId, details: { key: w.key, recipients: results.length, sent } });
  return sent;
}

export async function runAiWarnings(pool: pg.Pool, sender: Sender, log: PushLog, now = new Date()): Promise<number> {
  let sent = 0;
  for (const orgId of await organizationIds(pool)) sent += await withOrg(pool, orgId, (db) => warnOrg(db, orgId, sender, log, now));
  return sent;
}
