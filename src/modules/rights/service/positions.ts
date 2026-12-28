// Где действует роль: права службы — только там, где у человека подходящая должность (решение владельца 26.12, пункт Б6).
// Должность лишь ограничивает выданную роль и сама прав не даёт.
import type { Scope } from '../../../contract/index.ts';
import { grantsForRoles } from './grants.ts';
import type { Position } from './guard.ts';

/** Роль → должности, при которых она действует. Остальные роли от должности не зависят. */
const FITS: Partial<Record<string, readonly Position[]>> = { master: ['master', 'chief'], chief: ['chief'] };

const WORKER = 'worker';

export const roleFits = (role: string, position: Position): boolean => FITS[role]?.includes(position) ?? true;

const scopeOfRoles = (roles: string[], permission: string): Scope | null =>
  grantsForRoles(roles).find((g) => g.permission === permission)?.scope ?? null;

/**
 * Охват права по ролям в службе, где у человека эта должность. Роль, которой должность не подходит, сужается до прав работника:
 * мастер в чужой службе видит и выполняет свои заявки. Чего у роли нет (у начальника — выполнения работ), того не прибавляется.
 */
export function scopeAt(roles: string[], position: Position, permission: string): Scope | null {
  const fit = scopeOfRoles(roles.filter((r) => roleFits(r, position)), permission);
  if (fit === 'org' || fit === 'service') return fit;
  const misplaced = scopeOfRoles(roles.filter((r) => !roleFits(r, position)), permission);
  return fit ?? (misplaced && scopeOfRoles([WORKER], permission));
}

/** Даёт ли роль право на службу сотруднику с этой должностью. */
export const leadsAt = (p: { roles: string[]; position: Position | null }, permission: string): boolean => {
  if (!p.position) return false;
  const scope = scopeAt(p.roles, p.position, permission);
  return scope === 'service' || scope === 'org';
};

/** Похоже на ошибку в карточке: роль не действует ни в одной службе или у руководящей должности нет своей роли. */
export function mismatches(roles: string[], positions: Position[]): { idle: string[]; bare: Position[] } {
  if (!positions.length) return { idle: [], bare: [] };
  return {
    idle: roles.filter((r) => !positions.some((p) => roleFits(r, p))),
    bare: positions.filter((p) => p !== WORKER && !roles.some((r) => FITS[r]?.includes(p))),
  };
}
