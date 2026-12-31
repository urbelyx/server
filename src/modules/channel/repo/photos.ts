// Фото жителей: сведения о файлах. Фото без message_id ещё не в заявке (черновик или вопрос «к какой заявке»).
import type { Queryable } from '../../../db/pool.ts';

export interface PhotoRow {
  id: string;
  messageId: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
}
export interface NewPhoto {
  id: string;
  orgId: string;
  channel: string;
  eventId: string;
  index: number;
  sizeBytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
}

export async function photoOfEvent(db: Queryable, channel: string, eventId: string, index: number): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select id from channel.photos where channel = $1 and event_id = $2 and idx = $3`, [channel, eventId, index]);
  return rows[0]?.id ?? null;
}

/** false — такой снимок этого события уже есть (одновременный повтор). */
export async function insertPhoto(db: Queryable, p: NewPhoto): Promise<boolean> {
  const { rowCount } = await db.query(
    `insert into channel.photos (id, org_id, channel, event_id, idx, size_bytes, sha256, width, height)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (org_id, channel, event_id, idx) do nothing`,
    [p.id, p.orgId, p.channel, p.eventId, p.index, p.sizeBytes, p.sha256, p.width, p.height],
  );
  return rowCount === 1;
}

/** Снимки из списка, которые действительно пришли с этим событием. */
export async function photosOfEvent(db: Queryable, channel: string, eventId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<{ id: string }>(
    `select id from channel.photos where channel = $1 and event_id = $2 and id = any($3::uuid[]) and message_id is null order by idx`,
    [channel, eventId, ids],
  );
  return rows.map((r) => r.id);
}

/** Приложить фото к сообщению. Уже приложенные и удалённые пропускаются; возвращает, сколько приложено. */
export async function attachPhotos(db: Queryable, messageId: string, ids: string[]): Promise<number> {
  if (ids.length === 0) return 0;
  const { rowCount } = await db.query(
    `update channel.photos set message_id = $1 where id = any($2::uuid[]) and message_id is null`, [messageId, ids]);
  return rowCount ?? 0;
}

export async function photosOfTask(db: Queryable, taskId: string): Promise<PhotoRow[]> {
  const { rows } = await db.query<PhotoRow>(
    `select p.id, p.message_id as "messageId", p.size_bytes as "sizeBytes", p.width, p.height
     from channel.photos p join channel.task_messages m on m.id = p.message_id where m.task_id = $1 order by p.created_at, p.idx`,
    [taskId],
  );
  return rows;
}

/** Фото, которые так и не попали в заявку: строки удаляются, номера возвращаются для удаления файлов. Снимки неразобранных сообщений ждут человека. */
export async function takeLoosePhotos(db: Queryable, olderDays: number): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `delete from channel.photos p where message_id is null and created_at < now() - make_interval(days => $1)
       and not exists (select 1 from channel.events e where e.channel = p.channel and e.state in ('new', 'held', 'stuck')
         and (e.event_id = p.event_id or e.payload->'attachments' @> jsonb_build_array(jsonb_build_object('fileId', p.id))))
     returning id`, [olderDays]);
  return rows.map((r) => r.id);
}
