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
  workTypeId: string | null;
  title: string;
  description: string | null;
  address: TaskAddress;
  applicantPhone: string | null;
  serviceId: string;
  status: TaskStatus;
  source: { kind: 'manual' | 'call' | 'messenger' | 'meter'; externalId: string | null };
  assigneeId: string | null;
  needsAttention: boolean;
  attentionReason: string | null;
  quiet: boolean;
  escalationLevel: number;
  escalatedAt: string | null;
  startedAt: string | null;
  dueAt: string;
  receivedAt: string;
  emergencyGroup: string | null;
  externalDueAt: string | null;
  externalState: string | null;
  resultNote: string | null;
  createdAt: string;
  closedAt: string | null;
}

export const SELECT = `select id, org_id as "orgId", work_type_id as "workTypeId", title, description, address,
  applicant_phone as "applicantPhone", service_id as "serviceId", status,
  json_build_object('kind', source_kind, 'externalId', source_external_id) as source,
  assignee_id as "assigneeId", needs_attention as "needsAttention", attention_reason as "attentionReason", quiet,
  escalation_level as "escalationLevel", escalated_at as "escalatedAt", started_at as "startedAt",
  due_at as "dueAt", received_at as "receivedAt", emergency_group as "emergencyGroup", external_due_at as "externalDueAt",
  external_state as "externalState", result_note as "resultNote",
  created_at as "createdAt", closed_at as "closedAt"
  from core.tasks`;

export type NewTask = Omit<
  Task,
  'id' | 'orgId' | 'createdAt' | 'closedAt' | 'resultNote' | 'escalationLevel' | 'escalatedAt' | 'startedAt' | 'emergencyGroup' | 'quiet'
> & {
  createdAt: string;
  /** Задача создаётся уже закрытой (например, консультация, закрытая диспетчером). */
  closed?: boolean;
  /** «Только учёт»: без доставки, подъёма к начальству и «возможной аварии». */
  quiet?: boolean;
};

export async function insertTask(db: Queryable, orgId: string, t: NewTask): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.tasks (org_id, work_type_id, title, description, address, applicant_phone, service_id, status,
       source_kind, source_external_id, assignee_id, needs_attention, attention_reason, due_at, external_due_at,
       external_state, received_at, created_at, closed_at, quiet)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, case when $19 then now() end, $20)
     returning id`,
    [orgId, t.workTypeId, t.title, t.description, t.address, t.applicantPhone, t.serviceId, t.status, t.source.kind,
      t.source.externalId, t.assigneeId, t.needsAttention, t.attentionReason, t.dueAt, t.externalDueAt, t.externalState, t.receivedAt, t.createdAt,
      t.closed ?? false, t.quiet ?? false],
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

export interface Classification {
  workTypeId: string;
  serviceId: string;
  dueAt: string;
  status: TaskStatus;
  assigneeId: string | null;
  needsAttention: boolean;
  attentionReason: string | null;
  /** Новый заголовок; не указан — прежний. */
  title?: string;
  quiet?: boolean;
}

/** Указать вид работ и службу задачи (после нераспознанной темы): срок и доставка заново. */
export async function setClassification(db: Queryable, id: string, c: Classification): Promise<void> {
  await db.query(
    `update core.tasks set work_type_id = $2, service_id = $3, due_at = $4, status = $5, assignee_id = $6,
       needs_attention = $7, attention_reason = $8, escalation_level = 0, escalated_at = null,
       title = coalesce($9, title), quiet = $10,
       emergency_group = case when $10 then null else emergency_group end, updated_at = now()
     where id = $1`,
    [id, c.workTypeId, c.serviceId, c.dueAt, c.status, c.assigneeId, c.needsAttention, c.attentionReason,
      c.title ?? null, c.quiet ?? false],
  );
}

/** Сведения внешней системы по задаче: срок и состояние (только для показа). */
export async function setExternal(
  db: Queryable,
  id: string,
  e: { externalDueAt: string | null; externalState: string | null },
): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.tasks set external_due_at = $2, external_state = $3, updated_at = now()
     where id = $1 and (external_due_at, external_state) is distinct from ($2::timestamptz, $3::text)`,
    [id, e.externalDueAt, e.externalState],
  );
  return (rowCount ?? 0) > 0;
}
