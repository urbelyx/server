import type { Queryable } from '../../../db/pool.ts';

export interface WorkType {
  id: string;
  orgId: string;
  code: string;
  title: string;
  dueMinutes: number;
  serviceId: string | null;
  /** Уведомление, а не работа: задача из обращения создаётся сразу закрытой. */
  notification: boolean;
}

export interface WorkTypeFields {
  code?: string;
  title?: string;
  dueMinutes?: number;
  serviceId?: string | null;
  notification?: boolean;
}

const COLS = `id, org_id as "orgId", code, title, due_minutes as "dueMinutes", service_id as "serviceId", notification`;

export async function listWorkTypes(db: Queryable): Promise<WorkType[]> {
  const { rows } = await db.query<WorkType>(`select ${COLS} from core.work_types order by title, id`);
  return rows;
}

export async function getWorkType(db: Queryable, id: string): Promise<WorkType | null> {
  const { rows } = await db.query<WorkType>(`select ${COLS} from core.work_types where id = $1`, [id]);
  return rows[0] ?? null;
}

export async function insertWorkType(db: Queryable, orgId: string, f: WorkTypeFields): Promise<WorkType> {
  const { rows } = await db.query<WorkType>(
    `insert into core.work_types (org_id, code, title, due_minutes, service_id, notification)
     values ($1, $2, $3, $4, $5, $6) returning ${COLS}`,
    [orgId, f.code, f.title, f.dueMinutes, f.serviceId ?? null, f.notification ?? false],
  );
  return rows[0]!;
}

export async function updateWorkType(db: Queryable, id: string, f: WorkTypeFields): Promise<WorkType | null> {
  const { rows } = await db.query<WorkType>(
    `update core.work_types set title = coalesce($2, title), due_minutes = coalesce($3, due_minutes),
       service_id = case when $4 then $5 else service_id end, notification = coalesce($6, notification)
     where id = $1 returning ${COLS}`,
    [id, f.title ?? null, f.dueMinutes ?? null, 'serviceId' in f, f.serviceId ?? null, f.notification ?? null],
  );
  return rows[0] ?? null;
}

/** Вид работ по коду: есть — его номер, нет — создать (служебные виды, например задачи по электроэнергии). */
export async function ensureWorkType(db: Queryable, orgId: string, f: { code: string; title: string; dueMinutes: number }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.work_types (org_id, code, title, due_minutes) values ($1, $2, $3, $4)
     on conflict (org_id, code) do update set code = excluded.code returning id`,
    [orgId, f.code, f.title, f.dueMinutes],
  );
  return rows[0]!.id;
}
