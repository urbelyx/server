import type { Queryable } from '../../../db/pool.ts';
import { badRequest } from '../../../http/errors.ts';
import type { TaskStatus } from '../service/rules.ts';
import { SELECT, type Task } from './tasks.ts';

export interface TaskListQuery {
  serviceIds: string[] | null;
  assigneeId: string | null;
  status?: TaskStatus;
  needsAttention?: boolean;
  escalated?: boolean;
  emergency?: boolean;
  limit: number;
  cursor?: string;
}

function decodeCursor(cursor: string | undefined): [string, string] | [null, null] {
  if (!cursor) return [null, null];
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as [string, string];
    return [at, id];
  } catch {
    throw badRequest('Неверная метка продолжения списка');
  }
}

const encodeCursor = (t: Task) =>
  Buffer.from(JSON.stringify([new Date(t.createdAt).toISOString(), t.id])).toString('base64url');

/** Страница задач, новые сверху. Метка продолжения — время и номер последней задачи страницы. */
export async function listTasks(db: Queryable, q: TaskListQuery): Promise<{ items: Task[]; nextCursor: string | null }> {
  const [afterAt, afterId] = decodeCursor(q.cursor);
  const { rows } = await db.query<Task>(
    `${SELECT}
     where ($1::uuid[] is null or service_id = any($1))
       and ($2::uuid is null or assignee_id = $2)
       and ($3::text is null or status = $3)
       and ($4::boolean is null or needs_attention = $4)
       and ($5::timestamptz is null or (created_at, id) < ($5, $6::uuid))
       and ($8::boolean is null or ($8 = (escalation_level > 0 and status in ('new', 'assigned', 'in_progress'))))
       and ($9::boolean is null or ($9 = (emergency_group is not null and not quiet and status in ('new', 'assigned', 'in_progress'))))
     order by created_at desc, id desc limit $7`,
    [q.serviceIds, q.assigneeId, q.status ?? null, q.needsAttention ?? null, afterAt, afterId, q.limit + 1,
      q.escalated ?? null, q.emergency ?? null],
  );
  const items = rows.slice(0, q.limit);
  return { items, nextCursor: rows.length > q.limit ? encodeCursor(items[items.length - 1]!) : null };
}
