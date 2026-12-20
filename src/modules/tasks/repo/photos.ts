import type { Queryable } from '../../../db/pool.ts';
import type { PhotoType } from '../service/image.ts';

export interface PhotoRow {
  id: string;
  taskId: string;
  authorId: string;
  authorName: string | null;
  contentType: PhotoType;
  sizeBytes: number;
  createdAt: string;
}

const SELECT = `select id, task_id as "taskId", author_id as "authorId",
  (select p.name from core.people p where p.id = f.author_id) as "authorName",
  content_type as "contentType", size_bytes as "sizeBytes", created_at as "createdAt"
  from core.task_photos f`;

export async function listPhotos(db: Queryable, taskId: string): Promise<PhotoRow[]> {
  const { rows } = await db.query<PhotoRow>(`${SELECT} where task_id = $1 and deleted_at is null order by created_at, id`, [taskId]);
  return rows;
}

export async function getPhoto(db: Queryable, taskId: string, id: string): Promise<PhotoRow | null> {
  const { rows } = await db.query<PhotoRow>(`${SELECT} where task_id = $1 and id = $2 and deleted_at is null`, [taskId, id]);
  return rows[0] ?? null;
}

export async function countPhotos(db: Queryable, taskId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from core.task_photos where task_id = $1 and deleted_at is null`, [taskId]);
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
}

export async function insertPhoto(db: Queryable, p: NewPhoto): Promise<void> {
  await db.query(
    `insert into core.task_photos (id, org_id, task_id, author_id, content_type, size_bytes, sha256)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [p.id, p.orgId, p.taskId, p.authorId, p.contentType, p.sizeBytes, p.sha256],
  );
}

/** Убрать снимок из задачи: строка остаётся (кто и когда снимал), файл удаляет служба. */
export async function markDeleted(db: Queryable, id: string): Promise<void> {
  await db.query(`update core.task_photos set deleted_at = now() where id = $1 and deleted_at is null`, [id]);
}
