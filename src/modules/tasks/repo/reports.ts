// Отчёты с телефона (core.task_reports): каждая версия — своя строка.
import { journalOf } from '../../../db/journal-of.ts';
import type { Queryable } from '../../../db/pool.ts';
import { TURNED_OFF } from '../../people/index.ts';
import type { Change, Seen } from '../service/report-content.ts';
import type { FieldResult } from '../service/field-rules.ts';
import type { ListScope } from './list.ts';

export type ReportState = 'uploading' | 'awaiting_worker' | 'awaiting_review' | 'accepted' | 'rejected' | 'submitted' | 'replaced' | 'recheck';
export type HoldReason = 'content_changed' | 'other_work' | 'reassigned' | 'transferred' | 'cancelled' | 'closed' | 'already_done' | 'author_off';
export const WAITING: ReportState[] = ['uploading', 'awaiting_worker', 'awaiting_review'];

export interface NewReport {
  id: string;
  orgId: string;
  taskId: string;
  authorId: string;
  serviceId: string;
  assignmentId: string;
  chainId: string;
  revision: number;
  contentHash: string;
  text: string | null;
  fieldResult: FieldResult | null;
  photoIds: string[];
  seen: Seen | null;
  performedAt: string;
  composedAt: string;
  sentAt: string;
}

export interface ReportRow extends NewReport {
  changes: Change[];
  state: ReportState;
  holdReason: HoldReason | null;
  /** Чьим ответственным передан на разбор. */
  reviewServiceId: string | null;
  otherWork: string | null;
  receivedAt: string;
  photosAt: string | null;
  opinion: string | null;
  opinionBy: string | null;
  opinionAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  /** Есть более новая версия этого же отчёта. */
  superseded: boolean;
  /** Когда автора отключили после получения отчёта и до решения; потом его могли включить снова. */
  authorOffAt: string | null;
}

/** Поле в коде → колонка: из этого списка собираются и чтение, и правка. */
const COLUMNS: Record<keyof Omit<ReportRow, 'superseded' | 'authorOffAt'>, string> = {
  id: 'id', orgId: 'org_id', taskId: 'task_id', authorId: 'author_id', serviceId: 'service_id', assignmentId: 'assignment_id',
  chainId: 'chain_id', revision: 'revision', contentHash: 'content_hash', text: 'text', fieldResult: 'field_result',
  photoIds: 'photo_ids', seen: 'seen', changes: 'changes', state: 'state', holdReason: 'hold_reason', otherWork: 'other_work',
  reviewServiceId: 'review_service_id',
  performedAt: 'performed_at', composedAt: 'composed_at', sentAt: 'sent_at', receivedAt: 'received_at', photosAt: 'photos_at',
  opinion: 'opinion', opinionBy: 'opinion_by', opinionAt: 'opinion_at', decidedBy: 'decided_by', decidedAt: 'decided_at',
  decisionNote: 'decision_note',
};
const NEWER = 'exists (select 1 from core.task_reports n where n.chain_id = r.chain_id and n.revision > r.revision)';
const OFF = `select 1 from ${journalOf('person', 'r.author_id')} j where ${TURNED_OFF} and j.created_at >= r.received_at`;
const OFF_AT = `case when r.state <> 'submitted' then (select coalesce(
    min(j.created_at) filter (where j.created_at >= r.received_at and j.created_at <= coalesce(r.decided_at, 'infinity')),
    case when not p.active and r.decided_at is null then coalesce(max(j.created_at), r.received_at) end)
  from core.people p left join lateral ${journalOf('person', 'p.id')} j on ${TURNED_OFF} where p.id = r.author_id group by p.active) end`;
const SELECT = `select ${Object.entries(COLUMNS).map(([k, c]) => `r.${c} as "${k}"`).join(', ')}, ${NEWER} as "superseded", ${OFF_AT} as "authorOffAt" from core.task_reports r`;

export async function insertReport(db: Queryable, r: NewReport): Promise<void> {
  await db.query(
    `insert into core.task_reports (id, org_id, task_id, author_id, service_id, assignment_id, chain_id, revision, content_hash,
       text, field_result, photo_ids, seen, performed_at, composed_at, sent_at, state)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'uploading')`,
    [r.id, r.orgId, r.taskId, r.authorId, r.serviceId, r.assignmentId, r.chainId, r.revision, r.contentHash,
      r.text, r.fieldResult, r.photoIds, r.seen, r.performedAt, r.composedAt, r.sentAt],
  );
}

export async function getReport(db: Queryable, id: string, lock = false): Promise<ReportRow | null> {
  const { rows } = await db.query<ReportRow>(`${SELECT} where r.id = $1${lock ? ' for update' : ''}`, [id]);
  return rows[0] ?? null;
}

/** Последняя версия отчёта по назначению. */
export async function latestFor(db: Queryable, taskId: string, authorId: string, assignmentId: string): Promise<ReportRow | null> {
  const { rows } = await db.query<ReportRow>(
    `${SELECT} where r.task_id = $1 and r.author_id = $2 and r.assignment_id = $3 order by r.received_at desc, r.revision desc limit 1`,
    [taskId, authorId, assignmentId],
  );
  return rows[0] ?? null;
}

export type ReportChange = Partial<Pick<ReportRow,
  'changes' | 'state' | 'holdReason' | 'reviewServiceId' | 'otherWork' | 'photosAt' | 'opinion' | 'opinionBy' | 'opinionAt' | 'decidedBy' | 'decidedAt' | 'decisionNote'>>
  & { confirmedAt?: string; currentWork?: 'close' | 'continue' };

export async function updateReport(db: Queryable, id: string, change: ReportChange): Promise<void> {
  const all: Record<string, string> = { ...COLUMNS, confirmedAt: 'confirmed_at', currentWork: 'current_work' };
  const fields = Object.entries(change).filter(([, v]) => v !== undefined);
  const set = fields.map(([k], i) => `${all[k]} = $${i + 2}`).join(', ');
  const values = fields.map(([k, v]) => (k === 'changes' ? JSON.stringify(v) : v));
  await db.query(`update core.task_reports set ${set} where id = $1`, [id, ...values]);
}

export interface ReportFilter {
  taskId?: string;
  states?: ReportState[];
  authorId?: string;
  /** Чьи отчёты видны: службы, где задача сейчас или была у автора, и (или) свои задачи и отчёты; оба null — все. */
  scope?: Pick<ListScope, 'serviceIds' | 'assigneeId'>;
  newestFirst?: boolean;
  /** Без отклонённых версий, у которых уже есть исправление. */
  currentOnly?: boolean;
  limit: number;
}

export async function listReports(db: Queryable, f: ReportFilter): Promise<{ items: ReportRow[]; total: number }> {
  const where = `($1::uuid is null or r.task_id = $1) and ($2::text[] is null or r.state = any($2))
    and ($3::uuid is null or r.author_id = $3)
    and (($4::uuid[] is null and $5::uuid is null) or r.service_id = any($4) or r.author_id = $5
      or exists (select 1 from core.tasks t where t.id = r.task_id and (t.service_id = any($4) or t.assignee_id = $5)))
    and (not $6::boolean or r.state <> 'rejected' or not ${NEWER})`;
  const args = [f.taskId ?? null, f.states ?? null, f.authorId ?? null, f.scope?.serviceIds ?? null, f.scope?.assigneeId ?? null, f.currentOnly ?? false];
  const { rows } = await db.query<ReportRow>(
    `${SELECT} where ${where} order by r.received_at ${f.newestFirst ? 'desc' : 'asc'}, r.revision ${f.newestFirst ? 'desc' : 'asc'} limit $7`,
    [...args, f.limit],
  );
  if (rows.length < f.limit) return { items: rows, total: rows.length };
  const count = await db.query<{ n: number }>(`select count(*)::int as n from core.task_reports r where ${where}`, args);
  return { items: rows, total: count.rows[0]!.n };
}

/**
 * Отчёты, которым пора к другому человеку: неподтверждённый, а автор заявку уже не ведёт (подтверждать нечего),
 * или ждущий разбора, а заявку передали в другую службу. Автора отключали после получения отчёта — ждать его больше нечего,
 * даже если его уже включили снова.
 */
export async function misplacedReports(db: Queryable, limit: number): Promise<{ id: string; taskId: string }[]> {
  const { rows } = await db.query<{ id: string; taskId: string }>(
    `select r.id, r.task_id as "taskId" from core.task_reports r join core.tasks t on t.id = r.task_id join core.people p on p.id = r.author_id
     where (r.state = 'awaiting_worker' and (t.assignee_id is distinct from r.author_id or t.status not in ('assigned', 'in_progress')))
        or (r.state in ('uploading', 'awaiting_worker') and (not p.active or exists (${OFF})))
        or (r.state = 'awaiting_review' and t.service_id is distinct from r.review_service_id)
     order by r.received_at limit $1`,
    [limit],
  );
  return rows;
}

export async function setPhotoIds(db: Queryable, id: string, photoIds: string[]): Promise<void> {
  await db.query(`update core.task_reports set photo_ids = $2 where id = $1`, [id, photoIds]);
}

/** Чей отчёт (для уведомлений). */
export async function reportAuthor(db: Queryable, id: string): Promise<string | null> {
  const { rows } = await db.query<{ authorId: string }>(`select author_id as "authorId" from core.task_reports where id = $1`, [id]);
  return rows[0]?.authorId ?? null;
}
