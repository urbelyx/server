import type { Queryable } from '../../../db/pool.ts';
import { FIELD_WORK_JSON } from './field-work.ts';
import { EXTERNAL_ROUTE, REFERRAL_JSON } from './referrals.ts';
import type { HazardKind } from '../../hazard/index.ts';
import type { DispatchReason, DispatchState } from '../service/dispatch-rules.ts';
import type { TaskStatus } from '../service/rules.ts';
import { SIGNAL_FIELDS, type ReviewState } from './signal-fields.ts';
import { WAIT_JSON, type TaskWait } from './waits.ts';

export interface TaskAddress {
  houseId?: string | null;
  text: string;
  premise?: string | null;
  entrance?: string | null;
}

export type ResolutionKind = 'consultation' | 'solved_by_phone' | 'outage' | 'contacts_given' | 'passed_to_partner';
/** check — ждёт проверки диспетчером, linked — связь с отключением подтверждена. */
export interface TaskOutage { id: string; link: 'check' | 'linked' }

export interface Task {
  id: string;
  number: number;
  version: number;
  orgId: string;
  workTypeId: string | null;
  workTypeTitle: string | null;
  serviceName: string;
  servicePhone: string | null;
  assigneeName: string | null;
  photoCount: number;
  /** Создал помощник (ИИ) по домовому чату. */
  aiCreated: boolean;
  /** За сколько обращений считается в «возможной аварии». */
  reports: number;
  title: string;
  description: string | null;
  address: TaskAddress;
  applicantPhone: string | null;
  serviceId: string;
  status: TaskStatus;
  source: { kind: 'manual' | 'call' | 'messenger'; externalId: string | null };
  assigneeId: string | null;
  needsAttention: boolean;
  attentionReason: string | null;
  quiet: boolean;
  /** Житель написал, сотрудник ещё не ответил. */
  residentWaiting: boolean;
  escalationLevel: number;
  escalatedAt: string | null;
  startedAt: string | null;
  dueAt: string;
  receivedAt: string;
  emergencyGroup: string | null;
  externalDueAt: string | null;
  externalState: string | null;
  resultNote: string | null;
  resolution: ResolutionKind | null;
  outage: TaskOutage | null;
  cancelReason: string | null;
  returnReason: string | null;
  transferReason: string | null;
  createdAt: string;
  closedAt: string | null;
  fieldWork: unknown;
  /** Открытая передача в другую службу. */
  handover: { id: string; state: string; toServiceId: string; toServiceName: string; respondBy: string | null } | null;
  referral: unknown;
  /** Кому звонок передала внешняя система: факт, а не признак аварии. */
  externalRoute: string | null;
  /** Подбор исполнителя, пока он идёт или ждёт человека. */
  dispatch: { state: DispatchState; waitingUntil: string | null; reason: DispatchReason | null; pending: number } | null;
  /** Отложена: чего ждёт и до какого дня. */
  wait: TaskWait | null;
  complexity: number;
  /** Сложность поправил человек. */
  complexityManual: boolean;
  /** Признак опасности в тексте обращения. */
  hazard: HazardKind | null;
  emergency: boolean; // авария идёт сейчас; hazard и emergencyGroup остаются и после того, как её устранили
  emergencyConfirmed: boolean;
  originalText: string | null;
  originalTopic: string | null;
  triage: { by: { id: string; name: string }; at: string } | null;
  doneAt: string | null;
  review: ReviewState | null;
}

// Имена — подзапросами, а не соединением: так строка блокируется только в core.tasks, а отборы списка не двусмысленны.
export const SELECT = `select id, number::int as number, version, org_id as "orgId", work_type_id as "workTypeId",
  (select w.title from core.work_types w where w.id = core.tasks.work_type_id) as "workTypeTitle",
  (select s.title from core.services s where s.id = core.tasks.service_id) as "serviceName",
  (select s.phone from core.services s where s.id = core.tasks.service_id) as "servicePhone",
  (select p.name from core.people p where p.id = core.tasks.assignee_id) as "assigneeName",
  (select count(*)::int from core.task_photos f where f.task_id = core.tasks.id and f.deleted_at is null and (f.report_id is null or f.note_id is not null)) as "photoCount",
  ai_created as "aiCreated", reports, title, description, address,
  applicant_phone as "applicantPhone", service_id as "serviceId", status,
  json_build_object('kind', source_kind, 'externalId', source_external_id) as source,
  assignee_id as "assigneeId", needs_attention as "needsAttention", attention_reason as "attentionReason", quiet,
  resident_waiting as "residentWaiting",
  escalation_level as "escalationLevel", escalated_at as "escalatedAt", started_at as "startedAt",
  due_at as "dueAt", received_at as "receivedAt", emergency_group as "emergencyGroup", external_due_at as "externalDueAt",
  external_state as "externalState", result_note as "resultNote", resolution_kind as resolution,
  case when outage_id is not null then json_build_object('id', outage_id, 'link', outage_link) end as outage,
  cancel_reason as "cancelReason", return_reason as "returnReason", transfer_reason as "transferReason",
  created_at as "createdAt", closed_at as "closedAt", ${FIELD_WORK_JSON} as "fieldWork", ${SIGNAL_FIELDS},
  (select json_build_object('id', h.id, 'state', h.state, 'toServiceId', h.to_service_id, 'respondBy', h.respond_by,
     'toServiceName', (select s.title from core.services s where s.id = h.to_service_id))
   from core.task_handovers h where h.task_id = core.tasks.id and h.state in ('waiting', 'dispute')) as handover,
  ${REFERRAL_JSON} as referral, ${EXTERNAL_ROUTE} as "externalRoute", ${WAIT_JSON} as wait,
  coalesce(complexity, (select w.complexity from core.work_types w where w.id = core.tasks.work_type_id), 2)::int as complexity,
  complexity is not null as "complexityManual",
  (select json_build_object('state', d.state, 'waitingUntil', d.waiting_until, 'reason', d.reason, 'pending',
     (select count(*)::int from core.task_offers o where o.task_id = d.task_id and o.status = 'offered'))
   from core.task_dispatch d where d.task_id = core.tasks.id and d.state <> 'closed') as dispatch
  from core.tasks`;

export type NewTask = Omit<
  Task,
  | 'id' | 'number' | 'version' | 'orgId' | 'createdAt' | 'closedAt' | 'resultNote' | 'escalationLevel' | 'escalatedAt' | 'startedAt'
  | 'emergencyGroup' | 'quiet' | 'residentWaiting' | 'workTypeTitle' | 'serviceName' | 'servicePhone' | 'assigneeName' | 'photoCount' | 'aiCreated' | 'reports' | 'resolution' | 'outage' | 'cancelReason'
  | 'returnReason' | 'transferReason' | 'fieldWork' | 'handover' | 'referral' | 'externalRoute' | 'dispatch' | 'wait' | 'complexity' | 'complexityManual' | 'hazard' | 'emergency' | 'emergencyConfirmed' | 'originalText' | 'originalTopic' | 'triage' | 'doneAt' | 'review'
> & {
  createdAt: string;
  aiCreated?: boolean;
  reports?: number;
  hazard?: HazardKind | null;
  originalText?: string | null;
  originalTopic?: string | null;
  outage?: TaskOutage | null;
  resolution?: ResolutionKind | null;
  /** Задача создаётся уже закрытой (например, консультация, закрытая диспетчером). */
  closed?: boolean;
};

export async function insertTask(db: Queryable, orgId: string, t: NewTask): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.tasks (org_id, work_type_id, title, description, address, applicant_phone, service_id, status,
       source_kind, source_external_id, assignee_id, needs_attention, attention_reason, due_at, external_due_at,
       external_state, received_at, created_at, closed_at, ai_created, reports,
       hazard, original_text, original_topic, outage_id, outage_link, resolution_kind)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, case when $19 then now() end, $20, $21, $22, $23, $24, $25, $26, $27)
     returning id`,
    [orgId, t.workTypeId, t.title, t.description, t.address, t.applicantPhone, t.serviceId, t.status, t.source.kind,
      t.source.externalId, t.assigneeId, t.needsAttention, t.attentionReason, t.dueAt, t.externalDueAt, t.externalState, t.receivedAt, t.createdAt,
      t.closed ?? false, t.aiCreated ?? false, t.reports ?? 1, t.hazard ?? null, t.originalText ?? null, t.originalTopic ?? null,
      t.outage?.id ?? null, t.outage?.link ?? null, t.resolution ?? null],
  );
  return rows[0]!.id;
}

/**
 * Строка задачи под блокировкой — чтобы два действия над одной задачей не прошли одновременно. Сначала блокировка, потом
 * чтение: после ожидания база перечитывает только саму строку, а подзапросы (подбор, опасность, исполнитель) были бы прежними.
 * «no key» — ссылаться на занятую задачу можно: проход сигналов не ждёт человека, а человек — проход (иначе взаимная блокировка).
 */
export async function getTaskForUpdate(db: Queryable, id: string): Promise<Task | null> {
  await db.query('select 1 from core.tasks where id = $1 for no key update', [id]);
  return getTask(db, id);
}

export async function getTask(db: Queryable, id: string): Promise<Task | null> {
  const { rows } = await db.query<Task>(`${SELECT} where id = $1`, [id]);
  return rows[0] ?? null;
}

export async function getTasks(db: Queryable, ids: string[]): Promise<Map<string, Task>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query<Task>(`${SELECT} where id = any($1)`, [ids]);
  return new Map(rows.map((t) => [t.id, t]));
}

export interface TaskChange {
  status: TaskStatus;
  assigneeId?: string | null;
  needsAttention?: boolean;
  resultNote?: string | null;
  cancelReason?: string;
  closed?: boolean;
  started?: boolean;
  resolution?: ResolutionKind;
  returnReason?: string;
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
       resident_waiting = resident_waiting and not $8,
       started_at = case when $9 then now() else started_at end,
       resolution_kind = coalesce($10, resolution_kind),
       return_reason = coalesce($11, return_reason),
       done_at = case when $2 = 'done' and status <> 'done' then now()
                      when $2 in ('new', 'assigned', 'in_progress') then null else done_at end,
       updated_at = now()
     where id = $1`,
    [id, c.status, 'assigneeId' in c, c.assigneeId ?? null, c.needsAttention ?? null, c.resultNote ?? null,
      c.cancelReason ?? null, c.closed ?? false, c.started ?? false, c.resolution ?? null, c.returnReason ?? null],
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
       title = coalesce($9, title), quiet = $10, triage_by = null, triage_at = null,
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

export interface Transfer {
  serviceId: string;
  workTypeId: string | null;
  title: string;
  dueAt: string;
  status: TaskStatus;
  assigneeId: string | null;
  needsAttention: boolean;
  attentionReason: string | null;
  reason: string;
}

/**
 * Передать задачу в другую службу: исполнитель заново, причина остаётся у задачи. «Не взяли» считается заново,
 * подъём по аварии и просрочке (уровень 2 и выше) остаётся.
 */
export async function setTransfer(db: Queryable, id: string, t: Transfer): Promise<void> {
  await db.query(
    `update core.tasks set service_id = $2, work_type_id = $3, title = $4, due_at = $5, status = $6, assignee_id = $7,
       needs_attention = $8, attention_reason = $9, transfer_reason = $10,
       escalation_level = case when escalation_level >= 2 then escalation_level else 0 end,
       escalated_at = case when escalation_level >= 2 then escalated_at end,
       started_at = null, triage_by = null, triage_at = null, updated_at = now()
     where id = $1`,
    [id, t.serviceId, t.workTypeId, t.title, t.dueAt, t.status, t.assigneeId, t.needsAttention, t.attentionReason, t.reason],
  );
}

/** Отметка «житель написал»: версию задачи не меняет — чужое открытое действие не сбивается. */
export async function setResidentWaiting(db: Queryable, id: string, waiting: boolean): Promise<void> {
  await db.query(`update core.tasks set resident_waiting = $2 where id = $1 and resident_waiting <> $2`, [id, waiting]);
}

/** Правка адреса и описания: триггер версии на эти поля не смотрит — версия растёт здесь. */
export async function setTextFields(db: Queryable, id: string, address: TaskAddress, description: string | null): Promise<void> {
  await db.query(
    `update core.tasks set address = $2, description = $3, version = version + 1, updated_at = now() where id = $1`,
    [id, address, description],
  );
}

/** Служба по новому дому для нетронутой новой задачи: доставка и подъём заново. */
export async function setService(
  db: Queryable, id: string, serviceId: string,
  d: { status: TaskStatus; assigneeId: string | null; needsAttention: boolean; attentionReason: string | null },
): Promise<void> {
  await db.query(
    `update core.tasks set service_id = $2, status = $3, assignee_id = $4, needs_attention = $5, attention_reason = $6,
       escalation_level = 0, escalated_at = null, updated_at = now()
     where id = $1`,
    [id, serviceId, d.status, d.assigneeId, d.needsAttention, d.attentionReason],
  );
}
