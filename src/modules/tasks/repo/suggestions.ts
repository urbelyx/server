// Подсказки помощника к задачам (core.task_suggestions).
import type { Queryable } from '../../../db/pool.ts';

export interface SuggestionRow {
  id: string;
  taskId: string;
  taskNumber: number;
  taskStatus: string;
  serviceId: string;
  assigneeId: string | null;
  currentWorkTypeId: string | null;
  kind: 'work_type';
  workTypeId: string;
  fromWorkTypeId: string | null;
  fromTitle: string | null;
  toTitle: string;
  reason: string | null;
  status: string;
  createdAt: string;
}

const SELECT = `select s.id, s.task_id as "taskId", t.number::int as "taskNumber", t.status as "taskStatus", t.service_id as "serviceId",
  t.assignee_id as "assigneeId", t.work_type_id as "currentWorkTypeId", s.kind, s.work_type_id as "workTypeId",
  s.from_work_type_id as "fromWorkTypeId", (select w.title from core.work_types w where w.id = s.from_work_type_id) as "fromTitle",
  (select w.title from core.work_types w where w.id = s.work_type_id) as "toTitle", s.reason, s.status, s.created_at as "createdAt"
  from core.task_suggestions s join core.tasks t on t.id = s.task_id`;

export async function openSuggestions(db: Queryable, taskId: string | null, limit = 200): Promise<SuggestionRow[]> {
  const { rows } = await db.query<SuggestionRow>(
    `${SELECT} where s.status = 'proposed' and t.status = 'new' and ($1::uuid is null or s.task_id = $1)
     order by s.created_at desc limit $2`, [taskId, limit]);
  return rows;
}

export async function suggestionForUpdate(db: Queryable, id: string): Promise<SuggestionRow | null> {
  const { rows } = await db.query<SuggestionRow>(`${SELECT} where s.id = $1 for update of s`, [id]);
  return rows[0] ?? null;
}

/** Новые заявки за сутки без вида работ, о которых помощник ещё ничего не говорил. */
export async function unclassifiedAfter(db: Queryable, after: number, limit: number): Promise<{ id: string; number: number; text: string }[]> {
  const { rows } = await db.query<{ id: string; number: number; text: string }>(
    `select t.id, t.number::int as number, coalesce(nullif(t.description, ''), t.title) as text from core.tasks t
     where t.status = 'new' and t.work_type_id is null and t.created_at > now() - interval '24 hours' and t.number > $1
       and not exists (select 1 from core.task_suggestions s where s.task_id = t.id)
     order by t.number limit $2`, [after, limit]);
  return rows;
}

/** Новая подсказка; null — такая уже была (в том числе отклонённая). */
export async function insertSuggestion(
  db: Queryable, s: { orgId: string; taskId: string; workTypeId: string; fromWorkTypeId: string | null; reason: string | null; by: string },
): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.task_suggestions (org_id, task_id, kind, work_type_id, from_work_type_id, reason, proposed_by)
     values ($1, $2, 'work_type', $3, $4, $5, $6) on conflict (task_id, kind, work_type_id) do nothing returning id`,
    [s.orgId, s.taskId, s.workTypeId, s.fromWorkTypeId, s.reason, s.by]);
  return rows[0]?.id ?? null;
}

export async function closeSuggestion(db: Queryable, id: string, status: 'accepted' | 'rejected' | 'outdated', by: string | null) {
  await db.query(`update core.task_suggestions set status = $2, decided_by = $3, decided_at = now() where id = $1`, [id, status, by]);
}
