import type { Queryable } from '../../../db/pool.ts';
import { OPEN_EMERGENCY, scopeWhere, Where, type ListScope } from './list.ts';
import { IS_WAITING } from './waits.ts';

export interface TaskCounts {
  open: number;
  needsAttention: number;
  unassigned: number;
  overdue: number;
  inProgress: number;
  awaitingConfirm: number;
  emergency: number;
  mine: number;
  /** Новые, с исполнителем и без (как отбор status=new). */
  new: number;
  /** Открытые, поднятые выше по срокам (как отбор escalated=true). */
  escalated: number;
  /** Отложенные (как отбор waiting=true). */
  waiting: number;
}

const OPEN = `status in ('new', 'assigned', 'in_progress')`;
/**
 * Закрытые и отменённые ни в один счётчик не входят, а их со временем почти вся таблица. Условие записано двумя частями намеренно:
 * так база берёт строки по индексам tasks_open_due и tasks_done_waiting, а не читает все заявки.
 */
const LIVE = `(${OPEN} or status = 'done')`;

/** Счётчики вкладок одним проходом, без «тихих» задач. */
export async function countTasks(db: Queryable, scope: ListScope, me: string, serviceId?: string): Promise<TaskCounts> {
  const w = new Where();
  scopeWhere(w, scope);
  w.add(() => LIVE);
  w.add(() => 'not quiet');
  if (serviceId) w.add((n) => `service_id = ${n(serviceId)}`);
  const meParam = `$${w.values.push(me)}`;
  const { rows } = await db.query<TaskCounts>(
    `select count(*) filter (where ${OPEN})::int as open,
       count(*) filter (where ${OPEN} and needs_attention)::int as "needsAttention",
       count(*) filter (where status = 'new' and assignee_id is null)::int as unassigned,
       count(*) filter (where ${OPEN} and due_at < now())::int as overdue,
       count(*) filter (where status = 'in_progress')::int as "inProgress",
       count(*) filter (where status = 'done')::int as "awaitingConfirm",
       count(*) filter (where ${OPEN_EMERGENCY})::int as emergency,
       count(*) filter (where ${OPEN} and assignee_id = ${meParam})::int as mine,
       count(*) filter (where status = 'new')::int as new,
       count(*) filter (where ${OPEN} and escalation_level > 0)::int as escalated,
       count(*) filter (where ${IS_WAITING('id')})::int as waiting
     from core.tasks ${w.sql}`,
    w.values,
  );
  return rows[0]!;
}
