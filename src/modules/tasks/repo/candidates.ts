// Исполнители службы для подбора: специальности, смены, отсутствия и загрузка — одним запросом на службу.
import type { Queryable } from '../../../db/pool.ts';
import { hasPermission } from '../../rights/index.ts';
import { IS_WAITING } from './waits.ts';
import type { Span, Worker } from '../service/dispatch-rules.ts';

/** Насколько вперёд смотреть график: дальше ближайшая смена считается неизвестной. */
const HORIZON_DAYS = 31;

interface Row extends Omit<Worker, 'lastOfferedAt'> { roles: string[]; lastOfferedAt: Date | null }

const SPANS = (table: string, extra: string) => `coalesce((select json_agg(json_build_object(
    'from', extract(epoch from x.starts_at) * 1000, 'to', extract(epoch from x.ends_at) * 1000))
  from ${table} x where x.person_id = p.id and x.ends_at > $2 and x.starts_at < $2 + make_interval(days => ${HORIZON_DAYS}) ${extra}), '[]')`;

/**
 * Загрузка — сложность назначенных и начатых заявок в любой службе плюс предложений, на которые ещё ждём ответ.
 * Просроченные предложения, выполненные, отложенные и «тихие» заявки не считаются.
 */
export async function workersOf(db: Queryable, serviceId: string, now: Date): Promise<Worker[]> {
  const weight = `coalesce(t.complexity, (select w.complexity from core.work_types w where w.id = t.work_type_id), 2)`;
  const waiting = `from core.task_offers o join core.tasks t on t.id = o.task_id
    where o.person_id = p.id and o.status = 'offered' and o.expires_at > $2`;
  const { rows } = await db.query<Row>(
    `select p.id, p.roles, p.specialties, p.availability = 'offline' as offline,
       ${SPANS('core.duty_shifts', 'and x.service_id = $1')} as shifts,
       ${SPANS('core.absences', '')} as absences,
       (select coalesce(sum(${weight}), 0) from core.tasks t
         where t.assignee_id = p.id and t.status in ('assigned', 'in_progress') and not t.quiet and not (${IS_WAITING('t.id')}))::int
         + (select coalesce(sum(${weight}), 0) ${waiting})::int as load,
       (select count(*) ${waiting})::int as pending,
       (select max(o.offered_at) from core.task_offers o where o.person_id = p.id) as "lastOfferedAt"
     from core.service_members m join core.people p on p.id = m.person_id and p.active
     where m.service_id = $1 and m.position = 'worker'`,
    [serviceId, now],
  );
  const spans = (list: Span[]) => list.map((s) => ({ from: Number(s.from), to: Number(s.to) }));
  return rows
    .filter((r) => hasPermission(r.roles, 'tasks.complete'))
    .map((r) => ({
      id: r.id, specialties: r.specialties, offline: r.offline, load: r.load, pending: r.pending,
      shifts: spans(r.shifts), absences: spans(r.absences), lastOfferedAt: r.lastOfferedAt?.getTime() ?? null,
    }));
}
