import type { Queryable } from '../../../db/pool.ts';

export interface JournalQuery {
  actorId?: string;
  action?: string;
  objectType?: string;
  objectId?: string;
  taskNumber?: number;
  from?: string;
  to?: string;
  cursor?: string;
  limit: number;
  /** Охват service: записи о задачах этих служб и действия их сотрудников. null — вся организация. */
  serviceIds: string[] | null;
}

export interface JournalItem {
  id: string;
  at: string;
  actorId: string | null;
  actorName: string | null;
  action: string;
  objectType: string;
  objectId: string | null;
  taskNumber: number | null;
  details: Record<string, unknown>;
}

type Cursor = [string, string];

function decode(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    return Array.isArray(c) && c.length === 2 && c.every((x) => typeof x === 'string') ? (c as Cursor) : null;
  } catch {
    return null;
  }
}

/**
 * Заявка t, о которой запись j. Номер из текста берётся в своём подзапросе: сравнение t.id сразу с переводом object_id в uuid
 * из-за правила строк не попадает в указатель, и на каждую запись читались бы все заявки (та же причина, что у journalOf).
 */
const TASK_OF = `(select case when j.object_type = 'task' and j.object_id ~ '^[0-9a-f-]{36}$' then j.object_id::uuid end as id offset 0) n join core.tasks t on t.id = n.id`;

function where(q: JournalQuery, values: unknown[]): string {
  const add = (v: unknown) => `$${values.push(v)}`;
  const w: string[] = [];
  if (q.actorId) w.push(`j.actor_id = ${add(q.actorId)}`);
  if (q.action) w.push(q.action.includes('.') ? `j.action = ${add(q.action)}` : `j.action like ${add(`${q.action}.%`)}`);
  if (q.objectType) w.push(`j.object_type = ${add(q.objectType)}`);
  if (q.objectId) w.push(`j.object_id = ${add(q.objectId)}`);
  if (q.taskNumber) {
    w.push(`j.object_type = 'task' and j.object_id = (select t.id::text from core.tasks t where t.number = ${add(q.taskNumber)})`);
  }
  if (q.from) w.push(`j.created_at >= ${add(q.from)}`);
  if (q.to) w.push(`j.created_at < ${add(q.to)}`);
  if (q.serviceIds) {
    const s = add(q.serviceIds);
    w.push(`(exists (select 1 from ${TASK_OF} where t.service_id = any(${s}::uuid[]))
      or exists (select 1 from core.service_members m where m.person_id = j.actor_id and m.service_id = any(${s}::uuid[])))`);
  }
  const c = decode(q.cursor);
  if (c) w.push(`(j.created_at, j.id) < (${add(c[0])}::timestamptz, ${add(c[1])}::uuid)`);
  return w.length ? `where ${w.join(' and ')}` : '';
}

/** Страница журнала, новые сверху. */
export async function journalPage(db: Queryable, q: JournalQuery): Promise<{ items: JournalItem[]; nextCursor: string | null }> {
  const values: unknown[] = [];
  const filter = where(q, values);
  values.push(q.limit + 1);
  const { rows } = await db.query<JournalItem & { atRaw: string }>(
    `select j.id, j.created_at as at, to_char(j.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "atRaw",
       j.actor_id as "actorId", (select p.name from core.people p where p.id = j.actor_id) as "actorName",
       j.action, j.object_type as "objectType", j.object_id as "objectId",
       (select t.number::int from ${TASK_OF}) as "taskNumber", j.details
     from audit.journal j ${filter} order by j.created_at desc, j.id desc limit $${values.length}`,
    values,
  );
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  const nextCursor = more && last ? Buffer.from(JSON.stringify([last.atRaw, last.id])).toString('base64url') : null;
  const items = page.map((r) => {
    const item: Partial<typeof r> = { ...r };
    delete item.atRaw;
    return item as JournalItem;
  });
  return { items, nextCursor };
}
