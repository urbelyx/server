// Прежнее назначение по журналу: телефону на слово не верим.
import type { JournalRow } from '../../journal/index.ts';

/** Записи, после которых у задачи может смениться исполнитель (возврат начинает новую работу того же человека). */
const ASSIGNS = ['tasks.created', 'tasks.assign', 'tasks.take', 'tasks.transfer', 'tasks.classify', 'tasks.edit', 'tasks.return'];
const str = (v: unknown) => (typeof v === 'string' ? v : null);

export interface Assignment {
  id: string;
  serviceId: string | null;
  at: string;
  /** Место записи о назначении в журнале задачи. */
  index: number;
}

/** Последнее назначение задачи этому человеку и служба, в которой она тогда была. Не назначали — null. */
export function lastAssignment(rows: JournalRow[], personId: string): Assignment | null {
  let service: string | null = null;
  let found: Assignment | null = null;
  rows.forEach((r, index) => {
    if (!ASSIGNS.includes(r.action)) return;
    service = str(r.details.serviceId) ?? service;
    if (r.details.assigneeId === personId) found = { id: r.id, serviceId: service, at: r.at, index };
  });
  return found;
}

const WORK = ['tasks.start', 'tasks.complete', 'tasks.note', 'tasks.photo_added'];

/** Приступил ли нынешний исполнитель после своего назначения: начал, написал, снял или сдал. */
export function hasStarted(rows: JournalRow[], personId: string): boolean {
  const from = lastAssignment(rows, personId)?.index ?? -1;
  return rows.some((r, i) => i > from && r.actorId === personId && WORK.includes(r.action));
}

export interface TimelineEvent {
  event: string;
  at: string;
  clock: 'phone' | 'server';
}

function serverEvent(r: JournalRow, personId: string): string | null {
  const other = str(r.details.assigneeId) !== personId;
  if (r.action === 'tasks.edit') return 'content_changed';
  if (r.action === 'tasks.transfer') return 'transferred';
  if ((r.action === 'tasks.assign' || r.action === 'tasks.take') && other) return 'reassigned';
  if (r.action === 'tasks.cancel') return 'cancelled';
  return r.details.to === 'closed' ? 'closed' : null;
}

interface Times {
  authorId: string;
  performedAt: string;
  composedAt: string;
  sentAt: string;
  receivedAt: string;
  photosAt: string | null;
}

/**
 * Что за чем было, без вывода «сделано до передачи»: времена телефона и сервера стоят рядом и подписаны.
 * Имён и данных жителя здесь нет — ленту видит и бывший исполнитель.
 */
export function timeline(rows: JournalRow[], r: Times): TimelineEvent[] {
  const start = lastAssignment(rows, r.authorId);
  const iso = (v: string | Date) => new Date(v).toISOString();
  const list: TimelineEvent[] = [
    { event: 'performed', at: iso(r.performedAt), clock: 'phone' },
    { event: 'composed', at: iso(r.composedAt), clock: 'phone' },
    { event: 'sent', at: iso(r.sentAt), clock: 'phone' },
    { event: 'received', at: iso(r.receivedAt), clock: 'server' },
  ];
  if (r.photosAt) list.push({ event: 'photos_received', at: iso(r.photosAt), clock: 'server' });
  if (start) list.push({ event: 'assigned', at: iso(start.at), clock: 'server' });
  for (const row of rows.slice((start?.index ?? -1) + 1)) {
    const event = serverEvent(row, r.authorId);
    if (event) list.push({ event, at: iso(row.at), clock: 'server' });
  }
  return list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
