import type { Queryable } from '../../../db/pool.ts';
import type { PhotoType } from '../service/image.ts';

export interface PhotoRow {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string | null;
  contentType: PhotoType;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  noteId: string | null;
  createdAt: string;
}

const SELECT = `select id, task_id as "taskId", author_id as "authorId",
  (select p.name from core.people p where p.id = f.author_id) as "authorName",
  content_type as "contentType", size_bytes as "sizeBytes", width, height, note_id as "noteId", created_at as "createdAt"
  from core.task_photos f`;

/** Фото удержанного отчёта видно только в самом отчёте: в общий список оно попадает, когда отчёт принят. */
export const IN_TASK = `deleted_at is null and (report_id is null or note_id is not null)`;

export async function listPhotos(db: Queryable, taskId: string): Promise<PhotoRow[]> {
  const { rows } = await db.query<PhotoRow>(`${SELECT} where task_id = $1 and ${IN_TASK} order by created_at, id`, [taskId]);
  return rows;
}

export async function getPhoto(db: Queryable, taskId: string, id: string): Promise<PhotoRow | null> {
  const { rows } = await db.query<PhotoRow>(`${SELECT} where task_id = $1 and id = $2 and deleted_at is null`, [taskId, id]);
  return rows[0] ?? null;
}

export async function countPhotos(db: Queryable, taskId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from core.task_photos where task_id = $1 and report_id is null and deleted_at is null`, [taskId]);
  return rows[0]!.n;
}

export interface NewPhoto {
  id: string;
  orgId: string;
  taskId: string;
  authorId: string;
  contentType: PhotoType;
  sizeBytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  reportId?: string;
}

export async function insertPhoto(db: Queryable, p: NewPhoto): Promise<void> {
  await db.query(
    `insert into core.task_photos (id, org_id, task_id, author_id, content_type, size_bytes, sha256, width, height, report_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [p.id, p.orgId, p.taskId, p.authorId, p.contentType, p.sizeBytes, p.sha256, p.width, p.height, p.reportId ?? null],
  );
}

/** Убрать снимок из задачи: строка остаётся (кто и когда снимал), файл удаляет служба. */
export async function markDeleted(db: Queryable, id: string): Promise<void> {
  await db.query(`update core.task_photos set deleted_at = now() where id = $1 and deleted_at is null`, [id]);
}

/**
 * Свободные фото, приложенные после прошлого отчёта, относятся к новому отчёту о выполнении. Только снимки нынешнего
 * исполнителя и того, кто отчитывается: фото бывшего исполнителя в чужой отчёт не попадают.
 */
export async function attachToNote(db: Queryable, taskId: string, noteId: string, authorId: string): Promise<void> {
  await db.query(
    `update core.task_photos f set note_id = $2 where f.task_id = $1 and f.note_id is null and f.report_id is null and f.deleted_at is null
       and (f.author_id = $3 or f.author_id = (select t.assignee_id from core.tasks t where t.id = $1))`,
    [taskId, noteId, authorId]);
}

/** Фото отчёта с телефона — к записи о выполнении. */
export async function attachReportPhotos(db: Queryable, photoIds: string[], noteId: string): Promise<void> {
  await db.query(`update core.task_photos set note_id = $2 where id = any($1::uuid[]) and note_id is null`, [photoIds, noteId]);
}

export interface ReportPhoto {
  id: string;
  taskId: string;
  authorId: string;
  contentType: PhotoType;
  sha256: string;
}

/** Какие из заявленных в отчётах фото уже на сервере. */
export async function uploadedOf(db: Queryable, photoIds: string[]): Promise<Map<string, ReportPhoto>> {
  if (photoIds.length === 0) return new Map();
  const { rows } = await db.query<ReportPhoto>(
    `select id, task_id as "taskId", author_id as "authorId", content_type as "contentType", sha256
     from core.task_photos where id = any($1::uuid[]) and deleted_at is null`, [photoIds]);
  return new Map(rows.map((r) => [r.id, r]));
}

/** Закрепить свободные фото автора за его отчётом. Номера не указаны — все его свободные фото. Возвращает номера. */
export async function claimLoose(db: Queryable, taskId: string, authorId: string, reportId: string, ids: string[] | null): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `update core.task_photos set report_id = $3 where task_id = $1 and author_id = $2 and note_id is null and report_id is null
       and deleted_at is null and ($4::uuid[] is null or id = any($4)) returning id`,
    [taskId, authorId, reportId, ids]);
  return rows.map((r) => r.id);
}

/** Свободные фото автора по заявке: ещё не в отчёте и не в записи о выполнении. */
export async function looseOf(db: Queryable, taskId: string, authorId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select id from core.task_photos where task_id = $1 and author_id = $2 and note_id is null and report_id is null and deleted_at is null
     order by created_at, id`, [taskId, authorId]);
  return rows.map((r) => r.id);
}

export async function isReportPhoto(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.task_photos where id = $1 and report_id is not null`, [id]);
  return (rowCount ?? 0) > 0;
}
