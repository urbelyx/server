// Единственное место, где отчёты просят о напоминаниях. Своих напоминаний здесь нет: сроки, график сотрудника,
// повтор при недоставке и подъём выше ведёт общий модуль сигналов — его подключают при запуске ядра (connectSignals),
// так модули не ссылаются друг на друга по кругу. Не подключён — отчёт всё равно виден в списке ждущих.
import type { PoolClient } from 'pg';
import type { Task } from '../repo/tasks.ts';
import type { ReportRow } from '../repo/reports.ts';

export type ReportSignal = 'report_confirm' | 'report_review';

export interface SignalPort {
  /** Один открытый сигнал на вид и предмет; повторный вызов никого заново не оповещает. */
  open(db: PoolClient, s: { orgId: string; kind: ReportSignal; taskId: string; subjectId: string; serviceId: string; personId?: string }): Promise<unknown>;
  close(db: PoolClient, s: { kind: ReportSignal; subjectId: string; reason: string }): Promise<unknown>;
}

let port: SignalPort | null = null;
export function connectSignals(p: SignalPort | null): void {
  port = p;
}

/** Напоминать работнику, пока он не подтвердит; автор отчёта — единственный получатель. */
export async function askWorker(db: PoolClient, task: Task, r: ReportRow): Promise<void> {
  await port?.open(db, { orgId: r.orgId, kind: 'report_confirm', taskId: task.id, subjectId: r.id, serviceId: task.serviceId, personId: r.authorId });
}

/** Напоминать тем, кто принимает работу в службе, где заявка сейчас. */
export async function askReviewers(db: PoolClient, task: Task, r: ReportRow): Promise<void> {
  await port?.open(db, { orgId: r.orgId, kind: 'report_review', taskId: task.id, subjectId: r.id, serviceId: task.serviceId });
}

/** Отчёт больше не ждёт этого человека. */
export async function stopAsking(db: PoolClient, kind: ReportSignal, reportId: string, reason: string): Promise<void> {
  await port?.close(db, { kind, subjectId: reportId, reason });
}
