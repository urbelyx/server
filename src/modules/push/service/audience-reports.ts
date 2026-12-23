// Разовые события отчётов с телефона. Напоминания о неподтверждённых и неразобранных отчётах — дело модуля сигналов.
import type { PoolClient } from 'pg';
import type { RecentEntry } from '../../journal/index.ts';
import { staffOfService } from '../../people/index.ts';
import { hasPermission } from '../../rights/index.ts';
import { reportAuthor, type PushBrief } from '../../tasks/index.ts';
import type { Delivery } from './audience.ts';

export const REPORT_ACTIONS = ['tasks.report_held', 'tasks.report_accepted', 'tasks.report_rejected'];

const str = (v: unknown) => (typeof v === 'string' ? v : null);

/** Начальники и мастера службы, которые разбирают отчёты. */
async function reviewers(db: PoolClient, serviceId: string): Promise<string[]> {
  const staff = await staffOfService(db, serviceId);
  return staff.filter((p) => (p.position === 'chief' || p.position === 'master') && hasPermission(p.roles, 'tasks.confirm')).map((p) => p.id);
}

/** Отчёт ждёт разбора: ответственным службы заявки и прежней службы, а нынешнему исполнителю — чтобы не делал повторно. */
async function held(db: PoolClient, task: PushBrief, d: Record<string, unknown>, authorId: string): Promise<Delivery[]> {
  if (d.reason === 'content_changed') return [];
  const services = [...new Set([task.serviceId, str(d.reportServiceId)].filter((v): v is string => !!v))];
  const people = (await Promise.all(services.map((id) => reviewers(db, id)))).flat();
  const worker = task.assigneeId && task.assigneeId !== authorId ? [task.assigneeId] : [];
  return [
    { kind: 'report_arrived', to: worker },
    { kind: 'report_review', to: people.filter((p) => !worker.includes(p) && p !== authorId) },
  ];
}

export async function reportDeliveries(db: PoolClient, e: RecentEntry, task: PushBrief): Promise<Delivery[]> {
  const reportId = str(e.details.reportId);
  const authorId = reportId && (await reportAuthor(db, reportId));
  if (!authorId) return [];
  if (e.action === 'tasks.report_held') return held(db, task, e.details, authorId);
  if (e.action === 'tasks.report_rejected') return [{ kind: 'report_rejected', to: [authorId] }];
  const other = e.details.closes === true && task.assigneeId && task.assigneeId !== authorId ? [task.assigneeId] : [];
  return [{ kind: 'report_accepted', to: [authorId] }, { kind: 'report_closed', to: other }];
}
