import type { Queryable } from '../../../db/pool.ts';

export interface WorkloadRow {
  personId: string;
  name: string;
  position: string;
  open: number;
  inProgress: number;
  overdue: number;
  review: number;
  absentUntil: string | null;
}

/** Активные сотрудники службы и число их открытых задач (в любой службе). */
export async function workloadOf(db: Queryable, serviceId: string): Promise<WorkloadRow[]> {
  const { rows } = await db.query<WorkloadRow>(
    `select p.id as "personId", p.name, m.position,
       count(t.id) filter (where t.status in ('assigned', 'in_progress'))::int as open,
       count(t.id) filter (where t.status = 'in_progress')::int as "inProgress",
       count(t.id) filter (where t.status in ('assigned', 'in_progress') and t.due_at < now())::int as overdue,
       count(t.id) filter (where t.status = 'done')::int as review,
       (select max(a.ends_at) from core.absences a where a.person_id = p.id and a.starts_at <= now() and a.ends_at > now()) as "absentUntil"
     from core.service_members m
     join core.people p on p.id = m.person_id and p.active
     left join core.tasks t on t.assignee_id = p.id and not t.quiet
     where m.service_id = $1
     group by p.id, p.name, m.position`,
    [serviceId],
  );
  return rows;
}
