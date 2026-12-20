// Передать задачи сотрудника другому: каждая — обычным назначением (право, журнал, уведомление).
// Что передать нельзя, не валит остальное: причина возвращается в skipped.
import type { PoolClient } from 'pg';
import { HttpError, notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { assign } from './actions.ts';

export interface ReassignInput {
  targetId: string;
  taskIds?: string[];
}

interface Row { id: string; number: number | null; assigneeId: string | null; status: string }

async function candidates(db: PoolClient, personId: string, ids: string[] | undefined): Promise<Row[]> {
  const { rows } = await db.query<Row>(
    `select id, number::int as number, assignee_id as "assigneeId", status from core.tasks
     where ${ids ? 'id = any($2::uuid[])' : `assignee_id = $1 and status in ('assigned', 'in_progress')`}
     order by received_at`,
    ids ? [personId, ids] : [personId],
  );
  return rows;
}

export async function reassign(db: PoolClient, me: Principal, personId: string, input: ReassignInput) {
  const exists = await db.query(`select 1 from core.people where id = any($1::uuid[])`, [[personId, input.targetId]]);
  if ((exists.rowCount ?? 0) < (personId === input.targetId ? 1 : 2)) throw notFound();
  const moved: { taskId: string; number: number | null }[] = [];
  const skipped: { taskId: string; number: number | null; reason: string }[] = [];
  for (const t of await candidates(db, personId, input.taskIds)) {
    if (t.assigneeId !== personId) {
      skipped.push({ taskId: t.id, number: t.number, reason: 'Задача уже не у этого сотрудника' });
      continue;
    }
    await db.query('savepoint reassign_one');
    try {
      await assign(db, me, t.id, input.targetId);
      await db.query('release savepoint reassign_one');
      moved.push({ taskId: t.id, number: t.number });
    } catch (err) {
      await db.query('rollback to savepoint reassign_one');
      if (!(err instanceof HttpError)) throw err;
      skipped.push({ taskId: t.id, number: t.number, reason: err.status === 404 || err.status === 403 ? 'Нет права на эту задачу' : err.message });
    }
  }
  return { moved, skipped };
}
