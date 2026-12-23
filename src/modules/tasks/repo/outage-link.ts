// Связь обращения с отключением из реестра (core.outages): отметка на самой задаче.
import type { Queryable } from '../../../db/pool.ts';
import type { Delivery } from '../service/rules.ts';

/** Связь подтверждена: обращение закрыто с итогом outage, ремонтом не считается, из «возможной аварии» выходит. */
export async function setLinked(db: Queryable, id: string, outageId: string): Promise<void> {
  await db.query(
    `update core.tasks set status = 'closed', outage_id = $2, outage_link = 'linked', resolution_kind = 'outage', closed_at = now(),
       assignee_id = null, needs_attention = false, attention_reason = null, resident_waiting = false, emergency_group = null,
       escalation_level = 0, escalated_at = null, triage_by = null, triage_at = null, updated_at = now()
     where id = $1`, [id, outageId]);
}

/** На ремонт: связь снята, доставка и подъём заново. Версия растёт здесь: у ждавшей проверки статус мог не измениться. */
export async function setRepair(db: Queryable, id: string, d: Delivery, dueAt: string): Promise<void> {
  await db.query(
    `update core.tasks set status = $2, assignee_id = $3, needs_attention = $4, attention_reason = $5, due_at = $6,
       outage_id = null, outage_link = null, resolution_kind = null, closed_at = null,
       escalation_level = 0, escalated_at = null, version = version + 1, updated_at = now()
     where id = $1`, [id, d.status, d.assigneeId, d.needsAttention, d.attentionReason, dueAt]);
}

/** Адрес исправили: связь с другим отключением или без связи. Доставка и подъём заново, срок прежний. */
export async function setMoved(db: Queryable, id: string, serviceId: string, outageId: string | null, d: Delivery): Promise<void> {
  await db.query(
    `update core.tasks set service_id = $2, outage_id = $3, outage_link = case when $3::uuid is null then null else 'check' end,
       status = $4, assignee_id = $5, needs_attention = $6, attention_reason = $7,
       escalation_level = 0, escalated_at = null, updated_at = now()
     where id = $1`, [id, serviceId, outageId, d.status, d.assigneeId, d.needsAttention, d.attentionReason]);
}

/** Сколько обращений у отключений: ждут проверки и подтверждены. */
export async function outageTaskCounts(db: Queryable, outageIds: string[]): Promise<Map<string, { check: number; linked: number }>> {
  const { rows } = await db.query<{ id: string; check: number; linked: number }>(
    `select outage_id as id, count(*) filter (where outage_link = 'check' and status = 'new')::int as "check",
       count(*) filter (where outage_link = 'linked')::int as linked
     from core.tasks where outage_id = any($1::uuid[]) group by outage_id`, [outageIds]);
  return new Map(rows.map((r) => [r.id, { check: r.check, linked: r.linked }]));
}
