// Неотправленные сообщения бота: список для сотрудников и повтор копией в конец очереди чата.
import type { Queryable } from '../../../db/pool.ts';

export interface FailedRow {
  id: string;
  createdAt: string;
  failedAt: string;
  attempts: number;
  error: string | null;
  text: string;
  taskId: string | null;
  taskNumber: number | null;
  /** Служба заявки — для проверки охвата прав; наружу не отдаётся. */
  serviceId: string | null;
}

const COLS = `o.id, o.created_at as "createdAt", o.failed_at as "failedAt", o.attempts, o.error, left(o.text, 300) as text,
  o.task_id as "taskId", t.number::int as "taskNumber", t.service_id as "serviceId"`;

type DbRow = Omit<FailedRow, 'createdAt' | 'failedAt'> & { createdAt: Date; failedAt: Date };
const toRow = (r: DbRow): FailedRow => ({ ...r, createdAt: r.createdAt.toISOString(), failedAt: r.failedAt.toISOString() });

/** serviceIds = null — все; иначе только сообщения о заявках этих служб (withoutTask — и без заявки). */
export async function listFailed(db: Queryable, serviceIds: string[] | null, withoutTask: boolean, limit: number): Promise<FailedRow[]> {
  const { rows } = await db.query<DbRow>(
    `select ${COLS} from channel.outbox o left join core.tasks t on t.id = o.task_id
     where o.failed_at is not null and o.retried_at is null
       and ($1::uuid[] is null or t.service_id = any($1::uuid[]) or ($2 and o.task_id is null))
     order by o.failed_at desc, o.id limit $3`,
    [serviceIds, withoutTask, limit],
  );
  return rows.map(toRow);
}

export async function failedForUpdate(db: Queryable, id: string): Promise<(FailedRow & { retried: boolean }) | null> {
  const { rows } = await db.query<DbRow & { retried: boolean }>(
    `select ${COLS}, o.retried_at is not null as retried from channel.outbox o left join core.tasks t on t.id = o.task_id
     where o.id = $1 and o.failed_at is not null for update of o`,
    [id],
  );
  return rows[0] ? { ...toRow(rows[0]), retried: rows[0].retried } : null;
}

/** Копия в конец очереди того же чата; исходное помечается «отправлено повторно». */
export async function requeue(db: Queryable, id: string): Promise<void> {
  await db.query(
    `insert into channel.outbox (org_id, channel, chat_id, text, buttons, task_id)
     select org_id, channel, chat_id, text, buttons, task_id from channel.outbox where id = $1`,
    [id],
  );
  await db.query(`update channel.outbox set retried_at = clock_timestamp() where id = $1`, [id]);
}
