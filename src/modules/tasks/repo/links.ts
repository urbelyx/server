// Связанные заявки одного обращения (core.task_links): у отделённой записано, с какой заявки обращение началось.
import type { Queryable } from '../../../db/pool.ts';

/** Другая заявка из того же обращения. Введённого текста и сведений о жителе здесь нет: её видят и те, кому сама заявка закрыта. */
export interface LinkedTask {
  id: string;
  number: number;
  title: string;
  serviceName: string;
  status: string;
  first: boolean;
}

const FIRST = `coalesce((select k.first_id from core.task_links k where k.task_id = core.tasks.id), core.tasks.id)`;

/** Остальные заявки обращения — полем в списке полей core.tasks. Номера сначала собираются, потом заявки берутся по ним: с «или» база читала бы всю таблицу на каждую строку списка. */
export const LINKED_JSON = `(select coalesce(json_agg(json_build_object('id', x.id, 'number', x.number, 'title', coalesce(w.title, 'Вид работ уточняется'),
    'serviceName', s.title, 'status', x.status, 'first', x.id = f.id) order by x.number), '[]'::json)
  from (select ${FIRST} as id) f
    cross join lateral (select f.id as task_id union all select l.task_id from core.task_links l where l.first_id = f.id) m
    join core.tasks x on x.id = m.task_id
    join core.services s on s.id = x.service_id left join core.work_types w on w.id = x.work_type_id
  where m.task_id <> core.tasks.id)`;

/** Заявка t — отделённая: в числе обращений её не считают. */
export const IS_PART = (t: string) => `exists (select 1 from core.task_links l where l.task_id = ${t}.id)`;

/** Записать связь; from — заявка, которую делят, она может быть и сама отделённой. */
export async function insertLink(db: Queryable, orgId: string, taskId: string, from: string, by: string): Promise<void> {
  await db.query(
    `insert into core.task_links (task_id, org_id, first_id, created_by)
     values ($1, $2, coalesce((select first_id from core.task_links where task_id = $3), $3), $4)`, [taskId, orgId, from, by]);
}
