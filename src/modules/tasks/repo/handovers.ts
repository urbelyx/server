import type { Queryable } from '../../../db/pool.ts';
import { badRequest } from '../../../http/errors.ts';
import { EMERGENCY_NOW } from '../../dangers/index.ts';
import type { TaskAddress } from './tasks.ts';
import type { TaskStatus } from '../service/rules.ts';

export type HandoverState = 'waiting' | 'dispute' | 'accepted' | 'settled' | 'withdrawn' | 'closed';
export type HandoverCause = 'declined' | 'no_answer' | 'nobody' | 'repeat' | 'direct';

export interface Handover {
  id: string;
  taskId: string;
  state: HandoverState;
  cause: HandoverCause | null;
  fromServiceId: string;
  fromServiceName: string;
  toServiceId: string;
  toServiceName: string;
  reason: string;
  requestedBy: string;
  requestedByName: string | null;
  requestedAt: string;
  respondBy: string | null;
  answerReason: string | null;
  answeredByName: string | null;
  answeredAt: string | null;
  decidedServiceId: string | null;
  decidedServiceName: string | null;
  decisionReason: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  task: {
    id: string; number: number; version: number; title: string; description: string | null; address: TaskAddress;
    status: TaskStatus; dueAt: string; emergency: boolean;
  };
}

const person = (col: string) => `(select p.name from core.people p where p.id = h.${col})`;
const service = (col: string) => `(select s.title from core.services s where s.id = h.${col})`;
const SELECT = `select h.id, h.task_id as "taskId", h.state, h.cause, h.reason,
  h.from_service_id as "fromServiceId", ${service('from_service_id')} as "fromServiceName",
  h.to_service_id as "toServiceId", ${service('to_service_id')} as "toServiceName",
  h.requested_by as "requestedBy", ${person('requested_by')} as "requestedByName", h.requested_at as "requestedAt",
  h.respond_by as "respondBy", h.answer_reason as "answerReason", ${person('answered_by')} as "answeredByName", h.answered_at as "answeredAt",
  h.decided_service_id as "decidedServiceId", ${service('decided_service_id')} as "decidedServiceName",
  h.decision_reason as "decisionReason", ${person('decided_by')} as "decidedByName", h.decided_at as "decidedAt",
  json_build_object('id', t.id, 'number', t.number::int, 'version', t.version, 'title', t.title, 'description', t.description,
    'address', t.address, 'status', t.status, 'dueAt', t.due_at, 'emergency', ${EMERGENCY_NOW()}) as task
  from core.task_handovers h join core.tasks t on t.id = h.task_id`;

const OPEN = `h.state in ('waiting', 'dispute')`;

export async function getHandover(db: Queryable, id: string): Promise<Handover | null> {
  const { rows } = await db.query<Handover>(`${SELECT} where h.id = $1`, [id]);
  return rows[0] ?? null;
}

/** Открытая передача задачи. Вызывать, когда строка задачи уже занята: порядок блокировок — задача, потом передача. */
export async function lockOpen(db: Queryable, taskId: string): Promise<Handover | null> {
  const { rows } = await db.query<Handover>(`${SELECT} where h.task_id = $1 and ${OPEN} for update of h`, [taskId]);
  return rows[0] ?? null;
}

/**
 * Просили ли уже о передаче и получили ответ (отозванные не считаются). Передал сам диспетчер — спора между службами не было,
 * и всё, что было до этого, его решением закончено: обратная просьба идёт службе, а не снова к нему.
 */
export async function answeredBefore(db: Queryable, taskId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from core.task_handovers h where h.task_id = $1 and h.cause is distinct from 'direct'
       and (h.state in ('accepted', 'settled') or h.cause is not null)
       and not exists (select 1 from core.task_handovers d where d.task_id = $1 and d.cause = 'direct' and d.requested_at > h.requested_at)
     limit 1`, [taskId]);
  return (rowCount ?? 0) > 0;
}

export interface NewHandover {
  orgId: string;
  taskId: string;
  state: HandoverState;
  cause: HandoverCause | null;
  fromServiceId: string;
  toServiceId: string;
  reason: string;
  requestedBy: string;
  respondBy: string | null;
  emergencyTold: boolean;
}

export async function insertHandover(db: Queryable, h: NewHandover): Promise<string> {
  const settled = h.state === 'settled';
  const { rows } = await db.query<{ id: string }>(
    `insert into core.task_handovers (org_id, task_id, state, cause, from_service_id, to_service_id, reason, requested_by, respond_by,
       emergency_told, decided_by, decided_at, decided_service_id, decision_reason)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, case when $11 then $8::uuid end, case when $11 then now() end,
       case when $11 then $6::uuid end, case when $11 then $7::text end) returning id`,
    [h.orgId, h.taskId, h.state, h.cause, h.fromServiceId, h.toServiceId, h.reason, h.requestedBy, h.respondBy, h.emergencyTold, settled],
  );
  return rows[0]!.id;
}

/** Ответ службы. Отказ и молчание передают вопрос диспетчеру, срок ответа больше не идёт. */
export async function setAnswer(
  db: Queryable, id: string, state: HandoverState, a: { by: string | null; reason?: string; cause?: HandoverCause },
): Promise<void> {
  await db.query(
    `update core.task_handovers set state = $2, cause = coalesce($3, cause), answered_by = $4, answered_at = now(), answer_reason = $5 where id = $1`,
    [id, state, a.cause ?? null, a.by, a.reason ?? null]);
}

export async function setDecision(db: Queryable, id: string, by: string, serviceId: string, reason: string): Promise<void> {
  await db.query(
    `update core.task_handovers set state = 'settled', decided_by = $2, decided_at = now(), decided_service_id = $3, decision_reason = $4 where id = $1`,
    [id, by, serviceId, reason]);
}

export async function setFormerAssignee(db: Queryable, id: string, personId: string | null): Promise<void> {
  await db.query(`update core.task_handovers set former_assignee_id = $2 where id = $1`, [id, personId]);
}

/** Вёл ли сотрудник задачу в последней состоявшейся передаче. */
export async function isFormerAssignee(db: Queryable, taskId: string, personId: string): Promise<boolean> {
  const { rows } = await db.query<{ id: string | null }>(
    `select former_assignee_id as id from core.task_handovers
     where task_id = $1 and (state = 'accepted' or (state = 'settled' and decided_service_id <> from_service_id))
     order by coalesce(decided_at, answered_at) desc limit 1`, [taskId]);
  return rows[0]?.id === personId;
}

/** Причины для истории задачи: по номеру передачи. */
export async function reasonsOf(db: Queryable, taskId: string) {
  const { rows } = await db.query<{ id: string; reason: string; answerReason: string | null; decisionReason: string | null }>(
    `select id, reason, answer_reason as "answerReason", decision_reason as "decisionReason" from core.task_handovers where task_id = $1`, [taskId]);
  return new Map(rows.map((r) => [r.id, r]));
}

export interface HandoverQuery {
  /** null — все службы организации. */
  serviceIds: string[] | null;
  open: boolean;
  taskId?: string;
  limit: number;
  cursor?: string;
}

function decode(cursor: string): [string, string] {
  try {
    const c = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(c) && typeof c[0] === 'string' && typeof c[1] === 'string') return [c[0], c[1]];
  } catch { /* ниже — понятный отказ */ }
  throw badRequest('Неверная метка продолжения списка');
}

/** Открытых немного — они одной страницей; завершённые листаются. */
export async function listHandovers(db: Queryable, q: HandoverQuery): Promise<{ items: Handover[]; nextCursor: string | null }> {
  const after = !q.open && q.cursor ? decode(q.cursor) : null;
  const size = q.open ? 500 : q.limit;
  const { rows } = await db.query<Handover>(
    `${SELECT} where ${q.open ? OPEN : `not ${OPEN}`}
       and ($1::uuid[] is null or h.from_service_id = any($1) or h.to_service_id = any($1))
       and ($2::uuid is null or h.task_id = $2)
       and ($3::timestamptz is null or (h.requested_at, h.id) < ($3, $4::uuid))
     order by ${q.open ? `(h.state = 'dispute') desc, h.respond_by nulls first, h.id` : 'h.requested_at desc, h.id desc'} limit $5`,
    [q.serviceIds, q.taskId ?? null, after?.[0] ?? null, after?.[1] ?? null, size + 1]);
  const items = rows.slice(0, size);
  const last = items[items.length - 1];
  const nextCursor = !q.open && rows.length > size && last
    ? Buffer.from(JSON.stringify([new Date(last.requestedAt).toISOString(), last.id])).toString('base64url') : null;
  return { items, nextCursor };
}

/** answer — службы, за которые вошедший отвечает; seen — которые видит (null — все). */
export async function countHandovers(db: Queryable, answer: string[], seen: string[] | null) {
  const { rows } = await db.query<{ incoming: number; outgoing: number; disputes: number }>(
    `select count(*) filter (where h.state = 'waiting' and h.to_service_id = any($1::uuid[]))::int as incoming,
       count(*) filter (where h.state = 'waiting' and h.from_service_id = any($1::uuid[]))::int as outgoing,
       count(*) filter (where h.state = 'dispute' and ($2::uuid[] is null or h.from_service_id = any($2) or h.to_service_id = any($2)))::int as disputes
     from core.task_handovers h where ${OPEN}`, [answer, seen]);
  return rows[0]!;
}

export interface DueHandover {
  taskId: string;
  late: boolean;
}

/** Ждущие ответа, у которых вышел срок или задача стала «возможной аварией». Занятые задачи — в следующий раз. */
export async function lockDue(db: Queryable, now: Date): Promise<DueHandover[]> {
  const { rows } = await db.query<DueHandover>(
    `select h.task_id as "taskId", h.respond_by <= $1 as late from core.task_handovers h join core.tasks t on t.id = h.task_id
     where h.state = 'waiting' and (h.respond_by <= $1 or (not h.emergency_told and ${EMERGENCY_NOW()}))
     order by h.respond_by limit 200 for no key update of t skip locked`, [now.toISOString()]);
  return rows;
}

/** Задача стала «возможной аварией», пока ждали ответа: срок короче, но не длиннее прежнего. */
export async function setEmergencyTold(db: Queryable, id: string, respondBy: string): Promise<void> {
  await db.query(`update core.task_handovers set emergency_told = true, respond_by = least(respond_by, $2::timestamptz) where id = $1`, [id, respondBy]);
}
