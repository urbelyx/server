// Работы на карточке сигнала: принял его один человек, а делает другой, и видно должно быть обоих.
import type { Queryable } from '../../../db/pool.ts';
import { absentNow } from '../../services/index.ts';
import type { ListedSignal } from '../repo/list.ts';
import { worksOf, type Work } from '../repo/works.ts';

export type Seen = (w: { assigneeId: string | null; serviceId: string }) => boolean;

/** Виды, где ждут, что дело сдвинется. Остальные — о самой заявке: распределить, принять, разобрать. */
const ABOUT_TASK = ['overdue', 'not_taken'];

const live = (rows: ListedSignal[]) => rows.filter((s) => s.endedAt === null);

/** По чему искать работы: у аварии — её предмет, у срока и «не взяли» — сама заявка. */
const keyOf = (s: ListedSignal) => (s.kind === 'emergency' ? s.subjectId : ABOUT_TASK.includes(s.kind) ? s.taskId : null);

/** Чьей работы ещё ждут. Сданная ждёт начальника, и отсутствие исполнителя ей не мешает. */
const waitsFor = (w: Work) => (w.assignee && (w.status === 'assigned' || w.status === 'in_progress') ? w.assignee.id : null);

/** Работы всех сигналов списка: заявки одним запросом, отсутствующие другим. */
export async function worksFor(db: Queryable, rows: ListedSignal[]): Promise<(s: ListedSignal, sees: Seen) => object[]> {
  const now = live(rows);
  const subjects = now.filter((s) => s.kind === 'emergency').map((s) => s.subjectId);
  const taskIds = now.filter((s) => ABOUT_TASK.includes(s.kind)).flatMap((s) => s.taskId ?? []);
  const bySubject = new Map<string, Work[]>();
  const found = await worksOf(db, subjects, taskIds);
  const away = await absentNow(db, [...new Set(found.flatMap((w) => waitsFor(w) ?? []))]);
  for (const w of found) bySubject.set(w.subject, [...(bySubject.get(w.subject) ?? []), w]);
  return (s, sees) => {
    const key = s.endedAt === null ? keyOf(s) : null;
    return (key ? (bySubject.get(key) ?? []) : []).map((w) => card(w, sees, away.has(waitsFor(w) ?? '')));
  };
}

/** Имя исполнителя — как и адрес, только у заявки, которая человеку и так видна. Что его нет, видно всем, почему — никому: на решение это не влияет. */
const card = (w: Work, sees: Seen, away: boolean) => ({
  taskId: w.taskId, taskNumber: w.taskNumber, serviceId: w.serviceId, serviceName: w.serviceName, status: w.status,
  assigned: w.assignee !== null, assignee: sees({ assigneeId: w.assignee?.id ?? null, serviceId: w.serviceId }) ? w.assignee : null, away,
  startedAt: w.startedAt, lastActionAt: w.lastActionAt,
});
