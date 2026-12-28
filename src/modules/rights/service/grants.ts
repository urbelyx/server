import { loadContract, type Grant, type Scope } from '../../../contract/index.ts';

const WIDTH: Record<Scope, number> = { own: 1, service: 2, org: 3 };

/** Права пользователя по его ролям. Если право дано несколькими ролями — берётся самый широкий охват. */
export function grantsForRoles(roles: string[]): Grant[] {
  const best = new Map<string, Scope>();
  const known = loadContract().roles.filter((r) => roles.includes(r.code));
  for (const role of known) {
    for (const g of role.grants) {
      const current = best.get(g.permission);
      if (!current || WIDTH[g.scope] > WIDTH[current]) best.set(g.permission, g.scope);
    }
  }
  return [...best].map(([permission, scope]) => ({ permission, scope }));
}

/** Особая роль (администратор, директор, ответственный за сотрудников): её даёт только people.privileged. */
export const isPrivileged = (role: string): boolean => loadContract().roles.some((r) => r.code === role && r.privileged === true);

export const roleCodes = (): string[] => loadContract().roles.map((r) => r.code);

export function hasPermission(roles: string[], permission: string): boolean {
  return grantsForRoles(roles).some((g) => g.permission === permission);
}
