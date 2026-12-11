import type { Queryable } from '../../../db/pool.ts';
import type { TaskStatus } from '../service/rules.ts';

export interface TaskAddress {
  houseId?: string | null;
  text: string;
  premise?: string | null;
  entrance?: string | null;
}

export interface Task {
  id: string;
  orgId: string;
  workTypeId: string;
  title: string;
  address: TaskAddress;
  applicantPhone: string | null;
  serviceId: string;
  status: TaskStatus;
  source: { kind: 'manual' | 'call' | 'messenger'; externalId: string | null };
  assigneeId: string | null;
  needsAttention: boolean;
  attentionReason: string | null;
  escalationLevel: number;
  escalatedAt: string | null;
  startedAt: string | null;
  dueAt: string;
  externalDueAt: string | null;
  resultNote: string | null;
  createdAt: string;
  closedAt: string | null;
}

export const SELECT = `select id, org_id as "orgId", work_type_id as "workTypeId", title, address,
  applicant_phone as "applicantPhone", service_id as "serviceId", status,
  json_build_object('kind', source_kind, 'externalId', source_external_id) as source,
  assignee_id as "assigneeId", needs_attention as "needsAttention", attention_reason as "attentionReason",
  escalation_level as "escalationLevel", escalated_at as "escalatedAt", started_at as "startedAt",
  due_at as "dueAt", external_due_at as "externalDueAt", result_note as "resultNote",
  created_at as "createdAt", closed_at as "closedAt"
  from core.tasks`;

export type NewTask = Omit<
  Task,
  'id' | 'orgId' | 'createdAt' | 'closedAt' | 'resultNote' | 'externalDueAt' | 'escalationLevel' | 'escalatedAt' | 'startedAt'
> & {
  createdAt: string;
};

export async function insertTask(db: Queryable, orgId: string, t: NewTask): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.tasks (org_id, work_type_id, title, address, applicant_phone, service_id, status,
       source_kind, source_external_id, assignee_id, needs_attention, attention_reason, due_at, created_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) returning id`,
    [orgId, t.workTypeId, t.title, t.address, t.applicantPhone, t.serviceId, t.status, t.source.kind,
      t.source.externalId, t.assigneeId, t.needsAttention, t.attentionReason, t.dueAt, t.createdAt],
  );
  return rows[0]!.id;
}

/** Строка задачи под блокировкой — чтобы два действия над одной задачей не прошли одновременно. */
export async function getTaskForUpdate(db: Queryable, id: string): Promise<Task | null> {
  const { rows } = await db.query<Task>(`${SELECT} where id = $1 for update`, [id]);
  return rows[0] ?? null;
}

export async function getTask(db: Queryable, id: string): Promise<Task | null> {
  const { rows } = await db.query<Task>(`${SELECT} where id = $1`, [id]);
  return rows[0] ?? null;
}

export interface TaskChange {
  status: TaskStatus;
  assigneeId?: string | null;
  needsAttention?: boolean;
  resultNote?: string | null;
  cancelReason?: string;
  closed?: boolean;
  started?: boolean;
}

export async function updateTask(db: Queryable, id: string, c: TaskChange): Promise<void> {
  await db.query(
    `update core.tasks set status = $2,
       assignee_id = case when $3 then $4 else assignee_id end,
       needs_attention = coalesce($5, needs_attention),
       attention_reason = case when coalesce($5, needs_attention) then attention_reason else null end,
       result_note = coalesce($6, result_note),
       cancel_reason = coalesce($7, cancel_reason),
       closed_at = case when $8 then now() else closed_at end,
       started_at = case when $9 then now() else started_at end,
       updated_at = now()
     where id = $1`,
    [id, c.status, 'assigneeId' in c, c.assigneeId ?? null, c.needsAttention ?? null, c.resultNote ?? null,
      c.cancelReason ?? null, c.closed ?? false, c.started ?? false],
  );
}
