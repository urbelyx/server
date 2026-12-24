// Отчёт о выполнении с телефона: принять всегда, подтвердить работником. Разбор ответственным — report-review.ts.
import type { PoolClient } from 'pg';
import { conflict, forbidden, fromDbError, notFound } from '../../../http/errors.ts';
import { entriesFor } from '../../journal/index.ts';
import { lockPresence } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { fieldWorkOf } from '../repo/field-work.ts';
import { claimLoose } from '../repo/photos.ts';
import * as repo from '../repo/reports.ts';
import { getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { allows, canView } from './access.ts';
import { checkResult, type FieldResult } from './field-rules.ts';
import { fingerprint } from './fingerprint.ts';
import { notVisible } from './moved.ts';
import { lastAssignment } from './report-assignment.ts';
import { contentStamp, type Seen } from './report-content.ts';
import { lockHouseIfOver, reportDanger } from './report-danger.ts';
import { assess, hold, log, settle, submitConfirmed } from './report-flow.ts';
import { viewOne } from './report-view.ts';

export interface ReportInput {
  id: string;
  text?: string | null;
  fieldResult?: FieldResult;
  photoIds: string[];
  seen?: Seen;
  performedAt: string;
  composedAt: string;
  sentAt: string;
}

/** Заявка и отчёт под блокировкой, всегда в этом порядке: действия над одной заявкой идут по очереди. */
export async function lockReport(db: PoolClient, id: string, said?: string | null): Promise<{ task: Task; report: repo.ReportRow }> {
  const found = await repo.getReport(db, id);
  if (!found) throw notFound();
  if (said) await lockHouseIfOver(db, found.taskId);
  const task = (await getTaskForUpdate(db, found.taskId))!;
  await lockPresence(db, found.authorId);
  return { task, report: (await repo.getReport(db, id, true))! };
}

/** По какому назначению сдаёт отчёт: нынешнему, прежнему или по праву в службе (мастер). Иначе — отказ. */
async function assignmentFor(db: PoolClient, me: Principal, task: Task): Promise<{ id: string; serviceId: string; former: boolean }> {
  const found = lastAssignment(await entriesFor(db, 'task', task.id), me.userId);
  const former = task.assigneeId !== me.userId;
  if (found) return { id: found.id, serviceId: found.serviceId ?? task.serviceId, former };
  if (!canView(me, task)) throw await notVisible(db, me, task);
  if (!allows(me, 'tasks.complete', task)) throw forbidden();
  return { id: task.id, serviceId: task.serviceId, former: false };
}

/** Место новой версии: первая, исправление после отказа или замена ещё не решённой. Решённую не меняем. */
async function nextVersion(db: PoolClient, me: Principal, taskId: string, assignmentId: string, id: string) {
  const last = await repo.latestFor(db, taskId, me.userId, assignmentId);
  if (!last) return { chainId: id, revision: 1 };
  if (last.state === 'uploading' || last.state === 'awaiting_worker') {
    await repo.updateReport(db, last.id, { state: 'replaced' });
    await log(db, last, me.userId, 'replaced', { by: id });
  } else if (last.state !== 'rejected') {
    throw conflict('Отчёт по этой заявке уже отправлен', 'report_exists');
  }
  return { chainId: last.chainId, revision: last.revision + 1 };
}

/** Повтор отправки: тот же номер и те же данные — вернуть сохранённое. */
async function repeated(db: PoolClient, me: Principal, taskId: string, id: string, hash: string): Promise<boolean> {
  const prior = await repo.getReport(db, id);
  if (!prior) return false;
  if (prior.authorId !== me.userId || prior.taskId !== taskId || prior.contentHash !== hash) {
    throw conflict('Отчёт с этим номером уже сохранён с другими данными', 'report_id_reused');
  }
  return true;
}

export async function create(db: PoolClient, me: Principal, taskId: string, input: ReportInput) {
  if (input.text) await lockHouseIfOver(db, taskId);
  const task = await getTaskForUpdate(db, taskId);
  if (!task) throw notFound();
  const contentHash = fingerprint(input);
  if (await repeated(db, me, taskId, input.id, contentHash)) return viewOne(db, me, input.id);
  const assignment = await assignmentFor(db, me, task);
  if (task.quiet) throw conflict('Задача из прошлого — только учёт', 'quiet_task');
  const work = await fieldWorkOf(db, taskId);
  if (work) checkResult(work.kind, input.fieldResult);
  const version = await nextVersion(db, me, taskId, assignment.id, input.id);
  const row: repo.NewReport = {
    ...version, id: input.id, orgId: me.orgId, taskId, authorId: me.userId, serviceId: assignment.serviceId, assignmentId: assignment.id,
    contentHash, text: input.text?.trim() || null, fieldResult: input.fieldResult ?? null, photoIds: input.photoIds,
    seen: input.seen ?? null, performedAt: input.performedAt, composedAt: input.composedAt, sentAt: input.sentAt,
  };
  await repo.insertReport(db, row).catch((e) => Promise.reject(fromDbError(e) ?? e));
  await claimPhotos(db, row, assignment.former);
  const saved = (await repo.getReport(db, input.id))!;
  // Тревога — сразу, не дожидаясь фото и решения по отчёту. Повтор отправки сюда не доходит.
  const danger = await reportDanger(db, { orgId: me.orgId, actorId: me.userId }, task, saved.text);
  await log(db, saved, me.userId, 'received', { photos: saved.photoIds.length, former: assignment.former, ...(danger ?? {}) });
  await settle(db, me, task, input.id);
  return viewOne(db, me, input.id);
}

/** Уже загруженные снимки автора — к его отчёту. Бывшему исполнителю — все свободные: новый их себе не заберёт. */
async function claimPhotos(db: PoolClient, r: repo.NewReport, former: boolean): Promise<void> {
  const claimed = await claimLoose(db, r.taskId, r.authorId, r.id, former ? null : r.photoIds);
  const extra = claimed.filter((id) => !r.photoIds.includes(id));
  if (extra.length) await repo.setPhotoIds(db, r.id, [...r.photoIds, ...extra]);
}

export interface ConfirmInput {
  contentStamp: string;
  otherWork?: string;
}

/**
 * «Сделал эту работу» или «Сделал другое». Подтверждается то, что работник видел на экране: заявку успели изменить
 * ещё раз — отказ, пусть прочитает снова. Заявку успели передать или закрыть — подтверждать нечего, отчёт на разбор.
 */
export async function confirm(db: PoolClient, me: Principal, id: string, input: ConfirmInput) {
  const { task, report } = await lockReport(db, id, input.otherWork);
  if (report.authorId !== me.userId) throw notFound();
  if (report.state !== 'awaiting_worker') throw conflict('Отчёт уже не ждёт подтверждения', 'bad_state');
  const otherWork = input.otherWork?.trim() || null;
  const r = { ...report, otherWork };
  const { reason, changes } = await assess(db, task, r);
  const ownOpen = reason === null || reason === 'content_changed' || reason === 'other_work';
  if (ownOpen && input.contentStamp !== contentStamp(task)) {
    throw conflict('Заявку изменили ещё раз. Проверьте, что в ней сейчас, и подтвердите заново', 'task_changed_again');
  }
  await repo.updateReport(db, id, { otherWork, changes, confirmedAt: new Date().toISOString() });
  const danger = await reportDanger(db, { orgId: me.orgId, actorId: me.userId }, task, otherWork);
  await log(db, r, me.userId, otherWork ? 'other_work' : 'confirmed', { fields: changes.map((c) => c.field), ...(danger ?? {}) });
  if (reason && reason !== 'content_changed') await hold(db, me.userId, task, r, reason, changes);
  else await submitConfirmed(db, me, task, r);
  return viewOne(db, me, id);
}
