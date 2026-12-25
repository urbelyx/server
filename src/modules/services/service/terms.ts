// Общие правила любого назначения: срок, основание, запрет менять свои права.
import { dbNow } from '../../../db/clock.ts';
import type { Queryable } from '../../../db/pool.ts';
import { badRequest, HttpError } from '../../../http/errors.ts';

/** Запас на медленную связь: начало «сейчас» с телефона не считается прошлым. */
const LATE = 5 * 60_000;
export const ownRights = () => new HttpError(403, 'own_rights', 'Свои полномочия менять нельзя');

export function reasonOf(raw: string): string {
  const reason = raw.trim();
  if (!reason) throw badRequest('Укажите основание');
  return reason;
}

/** Срок назначения. Начало не указано — сейчас по часам базы: ими же проверяется, действует ли назначение. */
export async function period(db: Queryable, s: { startsAt?: string; endsAt?: string }): Promise<{ startsAt: string; endsAt: string | null }> {
  const now = Date.parse(await dbNow(db));
  const start = s.startsAt ? Date.parse(s.startsAt) : now;
  if (start < now - LATE) throw badRequest('Назначить задним числом нельзя');
  const end = s.endsAt ? Date.parse(s.endsAt) : null;
  if (end !== null && end <= Math.max(start, now)) throw badRequest('Срок должен закончиться позже начала');
  return { startsAt: new Date(start).toISOString(), endsAt: end === null ? null : new Date(end).toISOString() };
}
