// Куда идёт отчёт, когда пришли все фото: обычным путём, работнику на подтверждение или ответственному на разбор.
import type { PoolClient } from 'pg';
import { entriesFor, record, type JournalStep } from '../../journal/index.ts';
import { lockPresence } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as photos from '../repo/photos.ts';
import { getReport, updateReport, type HoldReason, type ReportRow } from '../repo/reports.ts';
import type { Task } from '../repo/tasks.ts';
import { complete } from './actions.ts';
import type { ReportNote } from './notes.ts';
import { lastAssignment } from './report-assignment.ts';
import { changesSince, type Change } from './report-content.ts';
import { askReviewers, askWorker, stopAsking } from './report-signals.ts';

const iso = (v: string) => new Date(v).toISOString();

/** Запись в историю заявки: только номера, коды и названия полей, без текста и адреса. */
export const log = (db: PoolClient, r: ReportRow, actorId: string | null, step: JournalStep<'tasks.report_'>, details: Record<string, unknown> = {}) =>
  record(db, {
    orgId: r.orgId, actorId, action: `tasks.report_${step}`, objectType: 'task', objectId: r.taskId,
    details: { reportId: r.id, revision: r.revision, ...details },
  });

interface Facts {
  task: Pick<Task, 'status' | 'assigneeId' | 'serviceId'>;
  report: Pick<ReportRow, 'authorId' | 'serviceId' | 'otherWork'>;
  /** Автор когда-то был исполнителем этой заявки. */
  wasAssigned: boolean;
  changes: Change[];
  /** Автора отключали, пока отчёт отправлялся или ждал. */
  authorOff?: boolean;
}

/** Почему отчёт нельзя провести как обычный; null — можно. */
export function holdFor({ task, report, wasAssigned, changes, authorOff }: Facts): HoldReason | null {
  if (task.status === 'cancelled' || task.status === 'closed') return task.status;
  const moved = task.assigneeId !== report.authorId && wasAssigned;
  if (moved) return task.serviceId === report.serviceId ? 'reassigned' : 'transferred';
  if (task.status === 'done') return 'already_done';
  if (report.otherWork) return 'other_work';
  if (authorOff) return 'author_off';
  return changes.length ? 'content_changed' : null;
}

export const noteOf = (r: ReportRow): ReportNote => ({
  reportId: r.id, authorId: r.authorId, text: r.text, photoIds: r.photoIds,
  performedAt: r.performedAt, composedAt: r.composedAt, sentAt: r.sentAt,
});

async function submit(db: PoolClient, me: Principal, task: Task, r: ReportRow): Promise<void> {
  await complete(db, me, task.id, r.text ?? undefined, undefined, r.fieldResult ?? undefined, noteOf(r));
  await updateReport(db, r.id, { state: 'submitted', holdReason: null });
}

/** Удержать: содержание изменилось — ждём работника, во всех остальных случаях решает ответственный. */
export async function hold(db: PoolClient, actorId: string | null, task: Task, r: ReportRow, reason: HoldReason, changes: Change[]): Promise<void> {
  const worker = reason === 'content_changed';
  await updateReport(db, r.id, {
    state: worker ? 'awaiting_worker' : 'awaiting_review', holdReason: reason, changes, ...(worker ? {} : { reviewServiceId: task.serviceId }),
  });
  await log(db, r, actorId, 'held', {
    reason, fields: changes.map((c) => c.field), reportServiceId: r.serviceId,
    ...(r.authorOffAt ? { authorOff: true, sentAt: iso(r.sentAt), authorOffAt: iso(r.authorOffAt), ...(await photoCounts(db, r)) } : {}),
  });
  if (worker) return askWorker(db, task, r);
  await stopAsking(db, 'report_confirm', r.id, reason);
  await askReviewers(db, task, r);
}

/** Почему удержать и что изменилось — по заявке и журналу на этот момент. */
export async function assess(db: PoolClient, task: Task, r: ReportRow): Promise<{ reason: HoldReason | null; changes: Change[] }> {
  const changes = changesSince(r.seen, task);
  const wasAssigned = !!lastAssignment(await entriesFor(db, 'task', task.id), r.authorId);
  return { reason: holdFor({ task, report: r, wasAssigned, changes, authorOff: !!r.authorOffAt }), changes };
}

/** Заявленные фото, которые уже на сервере: только снимки автора по этой же заявке. */
export function present(uploaded: Map<string, photos.ReportPhoto>, r: Pick<ReportRow, 'photoIds' | 'taskId' | 'authorId'>): Set<string> {
  return new Set(r.photoIds.filter((id) => {
    const p = uploaded.get(id);
    return p?.taskId === r.taskId && p.authorId === r.authorId;
  }));
}

/** Сколько фото отчёта дошло и сколько ждали. */
export async function photoCounts(db: PoolClient, r: ReportRow): Promise<{ photosReceived: number; photosExpected: number }> {
  return { photosReceived: present(await photos.uploadedOf(db, r.photoIds), r).size, photosExpected: r.photoIds.length };
}

export async function photosComplete(db: PoolClient, r: ReportRow): Promise<boolean> {
  const c = await photoCounts(db, r);
  return c.photosReceived >= c.photosExpected;
}

/**
 * Пришло последнее фото (или фото нет) — решить, что с отчётом. Не все — отчёт остаётся в загрузке; автора отключили —
 * ждать остальные не от кого, неполный отчёт сразу идёт ответственному.
 */
export async function settle(db: PoolClient, me: Principal, task: Task, id: string): Promise<void> {
  await lockPresence(db, me.userId);
  const r = (await getReport(db, id))!;
  const all = await photosComplete(db, r);
  if (all && r.photoIds.length && !r.photosAt) await updateReport(db, id, { photosAt: new Date().toISOString() });
  if (r.state !== 'uploading' || (!all && !r.authorOffAt)) return;
  const { reason, changes } = await assess(db, task, r);
  if (reason) await hold(db, me.userId, task, r, reason, changes);
  else await submit(db, me, task, r);
}

/** Работник подтвердил, что сделал именно эту работу. */
export async function submitConfirmed(db: PoolClient, me: Principal, task: Task, r: ReportRow): Promise<void> {
  await submit(db, me, task, r);
  await stopAsking(db, 'report_confirm', r.id, 'confirmed');
}
