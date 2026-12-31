// Вид работ и служба заявки после нераспознанной темы.
import type { Queryable } from '../../../db/pool.ts';
import type { TaskStatus } from '../service/rules.ts';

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
       title = coalesce($9, title), quiet = $10, triage_by = null, triage_at = null,
       emergency_group = case when $10 then null else emergency_group end, updated_at = now()
     where id = $1`,
    [id, c.workTypeId, c.serviceId, c.dueAt, c.status, c.assigneeId, c.needsAttention, c.attentionReason,
      c.title ?? null, c.quiet ?? false],
  );
}
