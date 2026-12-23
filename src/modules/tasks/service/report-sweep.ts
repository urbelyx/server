// Раз в минуту: отчёт ждёт не того человека. Заявку передали или закрыли, пока работник молчал, — подтверждать
// нечего, отчёт уходит на разбор; заявка ушла в другую службу — решают её ответственные. Работника отключили — то же.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { peopleOff } from '../../people/index.ts';
import { organizationIds } from '../repo/escalation.ts';
import { misplacedReports, updateReport, type ReportRow } from '../repo/reports.ts';
import type { Task } from '../repo/tasks.ts';
import { assess, hold, log } from './report-flow.ts';
import { askReviewers, stopAsking } from './report-signals.ts';
import { lockReport } from './reports.ts';

const BATCH = 200;

/** Автора отключили, подтвердить некому: решает ответственный, как если бы забрал отчёт сам. Без подтверждения отчёт не проводится. */
async function authorOff(db: PoolClient, task: Task, report: ReportRow): Promise<boolean> {
  if ((await peopleOff(db, [report.authorId])).length === 0) return false;
  await updateReport(db, report.id, { state: 'awaiting_review', reviewServiceId: task.serviceId });
  await log(db, report, null, 'moved', { serviceId: task.serviceId, authorOff: true });
  await stopAsking(db, 'report_confirm', report.id, 'author_off');
  await askReviewers(db, task, report);
  return true;
}

async function moveOne(db: PoolClient, id: string): Promise<boolean> {
  const { task, report } = await lockReport(db, id);
  if (report.state === 'awaiting_worker') {
    const { reason, changes } = await assess(db, task, report);
    if (!reason || reason === 'content_changed') return authorOff(db, task, report);
    await hold(db, null, task, report, reason, changes);
    return true;
  }
  if (report.state !== 'awaiting_review' || report.reviewServiceId === task.serviceId) return false;
  await updateReport(db, id, { reviewServiceId: task.serviceId });
  await log(db, report, null, 'moved', { serviceId: task.serviceId });
  await stopAsking(db, 'report_review', id, 'transferred');
  await askReviewers(db, task, report);
  return true;
}

export async function runReportSweep(pool: pg.Pool): Promise<number> {
  let moved = 0;
  for (const orgId of await organizationIds(pool)) {
    const found = await withOrg(pool, orgId, (db) => misplacedReports(db, BATCH));
    // Каждый отчёт — своей короткой транзакцией: одна занятая заявка не держит остальные.
    for (const r of found) if (await withOrg(pool, orgId, (db) => moveOne(db, r.id))) moved++;
  }
  return moved;
}
