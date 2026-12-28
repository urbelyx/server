// Раз в минуту: отчёт ждёт не того человека. Заявку передали или закрыли, пока работник молчал, — подтверждать
// нечего, отчёт уходит на разбор; заявка ушла в другую службу — решают её ответственные. Работника отключили — то же, даже если дошли не все фото.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { apart } from '../../../db/apart.ts';
import { withOrg } from '../../../db/pool.ts';
import { organizationIds } from '../repo/escalation.ts';
import { misplacedReports, updateReport } from '../repo/reports.ts';
import { assess, hold, log } from './report-flow.ts';
import { askReviewers, stopAsking } from './report-signals.ts';
import { lockReport } from './reports.ts';

const BATCH = 200;

async function moveOne(db: PoolClient, id: string): Promise<boolean> {
  const { task, report } = await lockReport(db, id);
  if (report.state === 'awaiting_worker' || (report.state === 'uploading' && report.authorOffAt)) {
    const { reason, changes } = await assess(db, task, report);
    if (!reason || reason === 'content_changed') return false;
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
    // Каждый отчёт — своей короткой транзакцией: ни занятая заявка, ни ошибка на одном отчёте не держат остальные.
    for (const { id } of found) await withOrg(pool, orgId, (db) => apart(db, `отчёт ${id}`, async () => { if (await moveOne(db, id)) moved++; }));
  }
  return moved;
}
