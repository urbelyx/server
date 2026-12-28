// Разбор отчёта ответственным: забрать у молчащего работника, заключение мастера, принять, не принять.
import type { PoolClient } from 'pg';
import { conflict, forbidden, notFound } from '../../../http/errors.ts';
import { entriesFor } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { saveResult } from '../repo/field-work.ts';
import { updateReport, WAITING, type ReportRow } from '../repo/reports.ts';
import { updateTask, type Task } from '../repo/tasks.ts';
import { canView } from './access.ts';
import { ensureNoEmergency } from './danger.ts';
import { acceptedAs } from '../../services/index.ts';
import { ensureMayAccept, isInterested, mayReview } from './acceptors.ts';
import { closeDispatch } from './dispatch.ts';
import { closeOpen } from './handover-note.ts';
import { keepReportNote } from './notes.ts';
import { reportDanger } from './report-danger.ts';
import { log, noteOf, photoCounts } from './report-flow.ts';
import { askReviewers, stopAsking } from './report-signals.ts';
import { currentWorkStarted, viewOne } from './report-view.ts';
import { lockReport } from './reports.ts';
import { ensureStillWorking } from './still-working.ts';
import { settleWait } from './wait-end.ts';

const OPEN = ['new', 'assigned', 'in_progress', 'done'];

export async function lockForReview(db: PoolClient, me: Principal, id: string, said?: string) {
  const found = await lockReport(db, id, said);
  await ensureStillWorking(db, me);
  if (!canView(me, found.task)) throw notFound();
  if (!WAITING.includes(found.report.state)) throw conflict('По этому отчёту решение уже есть', 'bad_state');
  return found;
}

function ensureReviewer(me: Principal, task: Task, r: ReportRow): void {
  if (!mayReview(me, task.serviceId) || isInterested(me, { ...task, authorId: r.authorId })) throw forbidden();
}

/** Работник не отвечает — отчёт разбирает ответственный. Подтверждения работника это не заменяет: в истории видно, кто забрал. */
export async function takeOver(db: PoolClient, me: Principal, id: string) {
  const { task, report } = await lockForReview(db, me, id);
  ensureReviewer(me, task, report);
  if (report.state !== 'awaiting_worker') throw conflict('Забирают только отчёт, который ждёт работника', 'bad_state');
  await updateReport(db, id, { state: 'awaiting_review', reviewServiceId: task.serviceId });
  await log(db, report, me.userId, 'taken');
  await stopAsking(db, 'report_confirm', id, 'taken');
  await askReviewers(db, task, report);
  return viewOne(db, me, id);
}

export async function addOpinion(db: PoolClient, me: Principal, id: string, text: string) {
  const { task, report } = await lockForReview(db, me, id, text);
  ensureReviewer(me, task, report);
  await updateReport(db, id, { opinion: text.trim(), opinionBy: me.userId, opinionAt: new Date().toISOString() });
  const danger = await reportDanger(db, { orgId: me.orgId, actorId: me.userId }, task, text);
  await log(db, report, me.userId, 'opinion', { ...(danger ?? {}) });
  return viewOne(db, me, id);
}

export type CurrentWork = 'close' | 'continue';

/** Закрывает ли принятый отчёт заявку. Работник сделал другое — никогда; исполнитель приступил — решает человек. */
export function closesTask(task: Pick<Task, 'status'>, otherWork: boolean, started: boolean, choice?: CurrentWork): boolean {
  if (otherWork) {
    if (choice === 'close') throw conflict('Работник сделал другое: таким отчётом заявку закрыть нельзя', 'other_work_never_closes');
    return false;
  }
  if (!OPEN.includes(task.status)) return false;
  if (started && !choice) {
    throw conflict('Нынешний исполнитель уже приступил. Решите, что с его работой: закрыть заявку или продолжать', 'current_work_decision_required');
  }
  return choice !== 'continue';
}

/** Закрыть заявку работой прежнего исполнителя: запись о выполнении — от его имени, с его временами и фото. */
async function closeBy(db: PoolClient, me: Principal, task: Task, r: ReportRow): Promise<void> {
  if (r.fieldResult) {
    await saveResult(db, task.id, {
      outcome: r.fieldResult.outcome, meterReading: r.fieldResult.meterReading?.trim().replace(',', '.') || null, sealNumber: r.fieldResult.sealNumber?.trim() || null,
    });
  }
  await keepReportNote(db, r.orgId, task.id, noteOf(r));
  await updateTask(db, task.id, { status: 'closed', closed: true, needsAttention: false, resultNote: r.text });
  await settleWait(db, task, { status: 'closed' }, me.userId);
  // Отвечать на передачу и предлагать исполнителям больше нечего.
  await closeOpen(db, me, task.id);
  await closeDispatch(db, r.orgId, me.userId, task.id, 'report_accepted');
}

export async function accept(db: PoolClient, me: Principal, id: string, choice?: CurrentWork) {
  const { task, report } = await lockForReview(db, me, id);
  ensureMayAccept(me, { ...task, authorId: report.authorId });
  const photos = await photoCounts(db, report);
  // Отключённый сотрудник остальные фото уже не пришлёт: принимать ли неполный отчёт, решает ответственный.
  if (photos.photosReceived < photos.photosExpected && !report.authorOffAt) throw conflict('Пришли не все фото отчёта. Принять можно, когда дойдут все', 'photos_incomplete');
  if (report.state !== 'awaiting_review') throw conflict('Отчёт ждёт подтверждения работника. Сначала заберите его на разбор', 'bad_state');
  const started = currentWorkStarted(task, report.authorId, await entriesFor(db, 'task', task.id));
  const closes = closesTask(task, !!report.otherWork, started, choice);
  if (closes) await ensureNoEmergency(db, task.id);
  if (closes) await closeBy(db, me, task, report);
  await updateReport(db, id, { state: 'accepted', decidedBy: me.userId, decidedAt: new Date().toISOString(), ...(choice ? { currentWork: choice } : {}) });
  const details = { as: await acceptedAs(db, me, task.serviceId), closes, currentWork: choice ?? null, currentWorkStarted: started, ...photos, ...(closes ? { from: task.status, to: 'closed' } : {}) };
  await log(db, report, me.userId, 'accepted', details);
  await stopAsking(db, 'report_review', id, 'accepted');
  return viewOne(db, me, id);
}

export async function reject(db: PoolClient, me: Principal, id: string, reason: string) {
  const { task, report } = await lockForReview(db, me, id, reason);
  ensureMayAccept(me, { ...task, authorId: report.authorId });
  await updateReport(db, id, { state: 'rejected', decidedBy: me.userId, decidedAt: new Date().toISOString(), decisionNote: reason.trim() });
  const danger = await reportDanger(db, { orgId: me.orgId, actorId: me.userId }, task, reason);
  await log(db, report, me.userId, 'rejected', { as: await acceptedAs(db, me, task.serviceId), ...(danger ?? {}) });
  await stopAsking(db, 'report_confirm', id, 'rejected');
  await stopAsking(db, 'report_review', id, 'rejected');
  return viewOne(db, me, id);
}
