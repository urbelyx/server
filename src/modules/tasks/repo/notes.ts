// Записи к задаче (core.task_notes): промежуточные отчёты, отчёты о выполнении, причины возврата.
import type { Queryable } from '../../../db/pool.ts';

export type NoteKind = 'progress' | 'complete' | 'return';

export interface NoteRow {
  id: string;
  kind: NoteKind;
  text: string;
  authorId: string | null;
  createdAt: string;
}

const COLS = `id, kind, text, author_id as "authorId", created_at as "createdAt"`;

export async function insertNote(
  db: Queryable,
  n: { orgId: string; taskId: string; authorId: string | null; kind: NoteKind; text: string },
): Promise<NoteRow> {
  const { rows } = await db.query<NoteRow>(
    `insert into core.task_notes (org_id, task_id, author_id, kind, text) values ($1, $2, $3, $4, $5) returning ${COLS}`,
    [n.orgId, n.taskId, n.authorId, n.kind, n.text],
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
