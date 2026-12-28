import { describe, expect, it } from 'vitest';
import { loadContract } from '../../../contract/index.ts';
import { grantsForRoles, leadsAt, mismatches, scopeAt, type Position } from '../index.ts';

const POSITIONS: Position[] = ['worker', 'master', 'chief'];
const WIDTH = { own: 1, service: 2, org: 3 };

describe('роль и должность', () => {
  it('должность только сужает: ни одно право не шире, чем даёт роль', () => {
    const { roles, permissions } = loadContract();
    for (const role of roles) {
      const given = new Map(grantsForRoles([role.code]).map((g) => [g.permission, g.scope]));
      for (const position of POSITIONS) {
        for (const { code } of permissions) {
          const scope = scopeAt([role.code], position, code);
          expect(scope ? WIDTH[scope] : 0, `${role.code} ${position} ${code}`).toBeLessThanOrEqual(given.has(code) ? WIDTH[given.get(code)!] : 0);
        }
      }
    }
  });

  it('права на всю организацию от должности не зависят', () => {
    for (const role of ['dispatcher', 'director', 'personnel', 'admin']) {
      for (const g of grantsForRoles([role])) for (const p of POSITIONS) expect(scopeAt([role], p, g.permission)).toBe(g.scope);
    }
  });

  it('мастер действует мастером и начальником, начальник — только начальником', () => {
    expect(POSITIONS.map((p) => leadsAt({ roles: ['master'], position: p }, 'tasks.assign'))).toEqual([false, true, true]);
    expect(POSITIONS.map((p) => leadsAt({ roles: ['chief'], position: p }, 'tasks.assign'))).toEqual([false, false, true]);
    expect(leadsAt({ roles: ['worker'], position: 'chief' }, 'tasks.assign')).toBe(false);
  });

  it('ошибки в карточках: роль нигде не действует, руководящая должность без роли', () => {
    expect(mismatches(['master'], ['master', 'worker'])).toEqual({ idle: [], bare: [] });
    expect(mismatches(['master'], ['worker'])).toEqual({ idle: ['master'], bare: [] });
    expect(mismatches(['chief'], ['chief', 'master'])).toEqual({ idle: [], bare: ['master'] });
    expect(mismatches(['dispatcher'], [])).toEqual({ idle: [], bare: [] });
  });
});
