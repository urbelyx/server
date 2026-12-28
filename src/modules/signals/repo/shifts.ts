import type { Queryable } from '../../../db/pool.ts';
import { absentNow } from '../../services/index.ts';

/** Кто из людей сейчас на смене в любой службе. */
export async function onShift(db: Queryable, personIds: string[], at: Date): Promise<Set<string>> {
  if (!personIds.length) return new Set();
  const { rows } = await db.query<{ id: string }>(
    `select distinct person_id as id from core.duty_shifts where person_id = any($1::uuid[]) and starts_at <= $2 and ends_at > $2`,
    [personIds, at.toISOString()]);
  return new Set(rows.map((r) => r.id));
}

const DAY_FROM = 9;
const DAY_TO = 18;
const TIME_ZONE = process.env.ORG_TIME_ZONE ?? 'Asia/Yekaterinburg';

/**
 * Можно ли сейчас беспокоить самого работника: не отсутствует и на смене. График на неделю вокруг не заполнен —
 * днём, с 9 до 18.
 */
export async function personFree(db: Queryable, personId: string, at: Date): Promise<boolean> {
  if ((await absentNow(db, [personId], at.toISOString())).has(personId)) return false;
  if ((await onShift(db, [personId], at)).size) return true;
  const { rowCount } = await db.query(
    `select 1 from core.duty_shifts where person_id = $1 and starts_at < $2::timestamptz + interval '7 days' and ends_at > $2::timestamptz - interval '7 days' limit 1`,
    [personId, at.toISOString()]);
  if (rowCount) return false;
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, hour: '2-digit', hourCycle: 'h23' }).format(at));
  return hour >= DAY_FROM && hour < DAY_TO;
}
