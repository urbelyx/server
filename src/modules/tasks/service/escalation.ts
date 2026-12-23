import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { record } from '../../journal/index.ts';
import { lockOpenTasks, organizationIds, setLevel, type OpenTask } from '../repo/escalation.ts';
import { dispatchTiming, type DispatchTiming } from '../repo/dispatch.ts';
import { escalationLevel } from './rules.ts';

const BATCH = 1000;
const levelOf = (t: OpenTask, now: Date) => escalationLevel(t, t, now);
const WHO = ['', 'master', 'chief', 'director'];

/**
 * Подбор исполнителя идёт сам — «не взяли» молчит (о неудаче сообщит он), после него отсчёт с первого
 * предложения, начала смены или принятия. Срок и просрочка считаются как обычно.
 */
function withDispatch(t: OpenTask, d: DispatchTiming | undefined): OpenTask {
  if (!d) return t;
  const from = d.countingFrom && Date.parse(d.countingFrom) > Date.parse(t.createdAt) ? d.countingFrom : t.createdAt;
  return { ...t, createdAt: from, notTakenMinutes: d.active ? null : t.notTakenMinutes };
}

/** Пересчитать уровни открытых задач одной организации. Возвращает, сколько задач поднялось. */
async function runForOrg(pool: pg.Pool, orgId: string, now: Date): Promise<number> {
  return withOrg(pool, orgId, async (db) => {
    let raised = 0;
    const tasks = await lockOpenTasks(db, BATCH);
    const timing = await dispatchTiming(db, tasks.map((t) => t.id), now);
    for (const t of tasks) {
      const level = levelOf(withDispatch(t, timing.get(t.id)), now);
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
