import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { lastActionAt, record } from '../../journal/index.ts';
import { lockOpenTasks, organizationIds, setLevel, type OpenTask } from '../repo/escalation.ts';
import { escalationLevel } from './rules.ts';

const BATCH = 1000;
const WHO = ['', 'master', 'chief', 'director'];

/** Задачу отдали другим людям или вернули: время на «взять в работу» считается заново. Общий срок не меняется. */
const HANDED_OVER = ['tasks.transfer', 'tasks.classify', 'tasks.return'];
const MOVED_BY_EDIT = { action: 'tasks.edit', key: 'serviceId' };

/** Пересчитать уровни одной порции открытых задач. Возвращает, сколько задач поднялось. */
async function raiseBatch(db: PoolClient, orgId: string, tasks: OpenTask[], now: Date): Promise<number> {
  let raised = 0;
  const handed = await lastActionAt(db, 'task', tasks.map((t) => t.id), HANDED_OVER, MOVED_BY_EDIT);
  for (const t of tasks) {
    const level = escalationLevel({ ...t, waitingSince: handed.get(t.id) ?? t.createdAt }, t, now);
    if (level === t.level) continue;
    await setLevel(db, t.id, level, level > t.level);
    if (level > t.level) {
      raised++;
      const details = { from: t.level, to: level, to_whom: WHO[level] };
      await record(db, { orgId, actorId: null, action: 'tasks.escalated', objectType: 'task', objectId: t.id, details });
    }
  }
  return raised;
}

/** Все открытые задачи организации; каждая порция — своя транзакция, чтобы не держать блокировки долго. */
async function runForOrg(pool: pg.Pool, orgId: string, now: Date, batch: number): Promise<number> {
  let raised = 0;
  let after: string | null = null;
  for (;;) {
    const last: OpenTask[] = await withOrg(pool, orgId, async (db) => {
      const tasks = await lockOpenTasks(db, batch, after);
      raised += await raiseBatch(db, orgId, tasks, now);
      return tasks;
    });
    if (last.length < batch) return raised;
    after = last.at(-1)!.id;
  }
}

/** Фоновая проверка сроков по всем организациям. Безопасно запускать с нескольких серверов сразу. */
export async function runEscalation(pool: pg.Pool, now = new Date(), batch = BATCH): Promise<number> {
  let raised = 0;
  for (const orgId of await organizationIds(pool)) raised += await runForOrg(pool, orgId, now, batch);
  return raised;
}
