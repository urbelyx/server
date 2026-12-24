// Связь обращения с отключением из реестра (core.outages): отметка на самой задаче.
import type { Queryable } from '../../../db/pool.ts';
import type { Addition } from '../../outages/index.ts';
import type { Delivery } from '../service/rules.ts';

/** Связь подтверждена: обращение закрыто с итогом outage, ремонтом не считается, из «возможной аварии» выходит.
 * Отметка «житель написал» остаётся: снимает её тот, кто прочитал. */
export async function setLinked(db: Queryable, id: string, outageId: string): Promise<void> {
  await db.query(
    `update core.tasks set status = 'closed', outage_id = $2, outage_link = 'linked', resolution_kind = 'outage', closed_at = now(),
       assignee_id = null, needs_attention = false, attention_reason = null, emergency_group = null,
       escalation_level = 0, escalated_at = null, triage_by = null, triage_at = null, updated_at = now()
     where id = $1`, [id, outageId]);
}

/** Обращения, закрытые этим отключением. */
export async function linkedTo(db: Queryable, outageId: string): Promise<{ id: string; houseId: string | null }[]> {
  const { rows } = await db.query<{ id: string; houseId: string | null }>(
    `select id, house_id as "houseId" from core.tasks where outage_id = $1 and outage_link = 'linked' and status = 'closed' order by id`, [outageId]);
  return rows;
}

/** Снова открыть: на ремонт (связь снята) или на проверку связи с отключением checkId. Доставка и подъём заново. Версия растёт здесь: у ждавшей проверки статус мог не измениться. */
export async function setRepair(db: Queryable, id: string, d: Delivery, dueAt: string, checkId: string | null = null): Promise<void> {
  await db.query(
    `update core.tasks set status = $2, assignee_id = $3, needs_attention = $4, attention_reason = $5, due_at = $6,
       outage_id = $7, outage_link = case when $7::uuid is null then null else 'check' end, resolution_kind = null, closed_at = null,
       escalation_level = 0, escalated_at = null, version = version + 1, updated_at = now()
     where id = $1`, [id, d.status, d.assigneeId, d.needsAttention, d.attentionReason, dueAt, checkId]);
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

/** Что житель дописал к заявке, по журналу: там признаки, а не слова. Записи без признаков — непонятные, их решает человек. */
export async function additionsOf(db: Queryable, taskId: string): Promise<Addition[]> {
  const { rows } = await db.query<{ about: Addition | null }>(
    `select details->'about' as about from audit.journal
     where object_type = 'task' and object_id = $1 and action = 'tasks.resident_message'`, [taskId]);
  return rows.map((r) => r.about ?? { unclear: true });
}

/** Житель дописал важное: открытая у сотрудника карточка устарела. */
export async function bumpVersion(db: Queryable, id: string): Promise<void> {
  await db.query(`update core.tasks set version = version + 1, updated_at = now() where id = $1`, [id]);
}
