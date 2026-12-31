// Записи к задаче (core.task_notes): промежуточные отчёты, отчёты о выполнении, причины возврата.
import type { Queryable } from '../../../db/pool.ts';

export type NoteKind = 'progress' | 'complete' | 'return';

export interface NoteRow {
  id: string;
  kind: NoteKind;
  text: string;
  authorId: string | null;
  createdAt: string;
  reportId: string | null;
  performedAt: string | null;
  composedAt: string | null;
  sentAt: string | null;
}

/** Когда запись составлена и отправлена, по часам телефона. */
export interface PhoneTimes {
  composedAt: string;
  sentAt: string;
}

/** Отчёт с телефона, из которого сделана запись, и его времена по часам телефона. */
export interface NoteSource extends PhoneTimes {
  reportId: string;
  performedAt: string;
}

const COLS = `id, kind, text, author_id as "authorId", created_at as "createdAt",
  report_id as "reportId", performed_at as "performedAt", composed_at as "composedAt", sent_at as "sentAt"`;

export async function insertNote(
  db: Queryable,
  n: { orgId: string; taskId: string; authorId: string | null; kind: NoteKind; text: string; from?: PhoneTimes & Partial<NoteSource> },
): Promise<NoteRow> {
  const { rows } = await db.query<NoteRow>(
    `insert into core.task_notes (org_id, task_id, author_id, kind, text, report_id, performed_at, composed_at, sent_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning ${COLS}`,
    [n.orgId, n.taskId, n.authorId, n.kind, n.text, n.from?.reportId ?? null, n.from?.performedAt ?? null, n.from?.composedAt ?? null, n.from?.sentAt ?? null],
  );
  return rows[0]!;
}

export async function notesOf(db: Queryable, taskId: string): Promise<NoteRow[]> {
  const { rows } = await db.query<NoteRow>(
    `select ${COLS} from core.task_notes where task_id = $1 order by created_at, id`,
    [taskId],
  );
  return rows;
}
