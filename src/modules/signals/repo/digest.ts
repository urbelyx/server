import type { Queryable } from '../../../db/pool.ts';

export interface DigestItem {
  taskId: string;
  number: number;
  title: string;
  serviceName: string;
  since: Date;
  waitingMinutes: number;
  responsible: { id: string; name: string }[];
}

export interface DigestPart {
  total: number;
  items: DigestItem[];
}

const FIELDS = `t.id as "taskId", t.number::int as number, t.title,
  (select x.title from core.services x where x.id = t.service_id) as "serviceName"`;
const names = (ids: string) => `coalesce((select json_agg(json_build_object('id', p.id, 'name', p.name) order by p.name)
  from core.people p where p.id in (${ids})), '[]'::json) as responsible`;
/** Кто отвечает за задачу: исполнитель, а нет его — начальники службы. */
const TASK_OWNER = names(`select t.assignee_id where t.assignee_id is not null union
  select m.person_id from core.service_members m where t.assignee_id is null and m.service_id = t.service_id and m.position = 'chief'`);
const RECIPIENTS = names(`select r.person_id from core.signal_recipients r where r.signal_id = s.id`);

async function part(db: Queryable, sql: string, values: unknown[]): Promise<DigestPart> {
  const { rows } = await db.query<DigestItem & { total: number }>(sql, values);
  return { total: rows[0]?.total ?? 0, items: rows.map((r) => ({
    taskId: r.taskId, number: r.number, title: r.title, serviceName: r.serviceName, since: r.since,
    waitingMinutes: Math.max(0, r.waitingMinutes), responsible: r.responsible,
  })) };
}

const waiting = (from: string) => `floor(extract(epoch from ($1::timestamptz - ${from})) / 60)::int as "waitingMinutes"`;

export const overduePart = (db: Queryable, at: string, limit: number) => part(db,
  `select ${FIELDS}, t.due_at as since, ${waiting('t.due_at')}, ${TASK_OWNER}, count(*) over ()::int as total from core.tasks t
   where t.status in ('new', 'assigned', 'in_progress') and not t.quiet and t.due_at <= $1 order by t.due_at limit $2`, [at, limit]);

/** Ждут приёмки дольше срока (у аварийных он короче). */
export const reviewPart = (db: Queryable, at: string, limit: number, hours: number, urgentHours: number) => part(db,
  `select ${FIELDS}, t.done_at as since, ${waiting('t.done_at')}, ${RECIPIENTS}, count(*) over ()::int as total from core.tasks t
   left join core.signals s on s.kind = 'review' and s.subject_id = t.id and s.ended_at is null
   where t.status = 'done' and not t.quiet and t.done_at <= $1::timestamptz - make_interval(hours =>
     case when t.emergency_group is not null or t.hazard is not null then $4::int else $3::int end) order by t.done_at limit $2`,
  [at, limit, hours, urgentHours]);

/** Сигналы, которые прошли весь порядок и остались без ответа. Обычные просрочки и приёмка — в своих частях. */
export const unansweredPart = (db: Queryable, at: string, limit: number) => part(db,
  `select ${FIELDS}, s.opened_at as since, ${waiting('s.opened_at')}, ${RECIPIENTS}, count(*) over ()::int as total
   from core.signals s join core.tasks t on t.id = s.task_id
   where s.ended_at is null and s.accepted_by is null and (s.round > 1 or s.unreached) and s.kind not in ('overdue', 'review')
   order by (s.kind = 'emergency') desc, s.opened_at limit $2`, [at, limit]);

/** Сводка этого дня ещё не уходила? Отметка ставится сразу; второй сервер ждёт замок и видит её. */
export async function claimDay(db: Queryable, orgId: string, day: string): Promise<boolean> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('digest:' || $1, 0))`, [orgId]);
  const { rowCount } = await db.query(
    `select 1 from audit.journal where object_type = 'organization' and object_id = $1 and action = 'signals.digest'
       and details->>'day' = $2 and created_at > now() - interval '3 days' limit 1`, [orgId, day]);
  return !rowCount;
}
