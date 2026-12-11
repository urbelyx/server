import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { record } from '../../journal/index.ts';
import { lockOpenTasks, organizationIds, setLevel } from '../repo/escalation.ts';
import { escalationLevel } from './rules.ts';

const BATCH = 1000;
const WHO = ['', 'master', 'chief', 'director'];

/** Пересчитать уровни открытых задач одной организации. Возвращает, сколько задач поднялось. */
async function runForOrg(pool: pg.Pool, orgId: string, now: Date): Promise<number> {
  return withOrg(pool, orgId, async (db) => {
    let raised = 0;
    for (const t of await lockOpenTasks(db, BATCH)) {
      const level = escalationLevel(t, t, now);
      if (level === t.level) continue;
      await setLevel(db, t.id, level, level > t.level);
      if (level > t.level) {
        raised++;
        const details = { from: t.level, to: level, to_whom: WHO[level] };
        await record(db, { orgId, actorId: null, action: 'tasks.escalated', objectType: 'task', objectId: t.id, details });
      }
    }
    return raised;
  });
}

/** Фоновая проверка сроков по всем организациям. Безопасно запускать с нескольких серверов сразу. */
export async function runEscalation(pool: pg.Pool, now = new Date()): Promise<number> {
  let raised = 0;
  for (const orgId of await organizationIds(pool)) raised += await runForOrg(pool, orgId, now);
  return raised;
}
