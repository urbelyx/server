// Причина отсутствия (решение владельца 31.12): её видят те, кто ведёт график сотрудника, и он сам. Остальным — только «отсутствует».
import type { Queryable } from '../../../db/pool.ts';
import { scopeOf, servicesWith, type Principal } from '../../rights/index.ts';
import { membersAmong } from '../repo/absences.ts';

/** О ком из этих людей вошедшему видна причина. Один запрос на весь список. */
export async function reasonSeenFor(db: Queryable, me: Principal, personIds: string[]): Promise<(personId: string) => boolean> {
  if (scopeOf(me, 'duty.manage') === 'org') return () => true;
  const seen = await membersAmong(db, [...new Set(personIds)], servicesWith(me, 'duty.manage'));
  return (personId) => personId === me.userId || seen.has(personId);
}
