import type { Queryable } from '../../../db/pool.ts';
import type { SignalKind } from '../../settings/index.ts';
import { DANGERS_JSON, EMERGENCY_TASKS, type DangerKind } from '../../tasks/index.ts';

export interface ListedSignal {
  id: string;
  kind: SignalKind;
  subjectId: string;
  taskId: string | null;
  taskNumber: number | null;
  title: string | null;
  addressText: string | null;
  assigneeId: string | null;
  serviceId: string;
  serviceName: string;
  step: number;
  openedAt: Date;
  nextAt: Date | null;
  acceptedBy: { id: string; name: string } | null;
  acceptedAt: Date | null;
  endedAt: Date | null;
  confirmed: boolean;
  dangers: { kind: DangerKind; at: string }[];
  reports: number;
  noDuty: boolean;
  unreached: boolean;
  handover: boolean;
  recipients: { personId: string; name: string; reason: string; step: number; notifiedAt: string; sentAt: string | null }[];
}

/** Последнее обращение к каждому человеку; время отправки — последнее удавшееся. */
const RECIPIENTS = `coalesce((select json_agg(x order by x.step, x.name) from (
  select distinct on (r.person_id) r.person_id as "personId", p.name, r.reason, r.step, r.created_at as "notifiedAt",
    (select max(y.sent_at) from core.signal_recipients y where y.signal_id = r.signal_id and y.person_id = r.person_id) as "sentAt"
  from core.signal_recipients r join core.people p on p.id = r.person_id where r.signal_id = s.id order by r.person_id, r.round desc) x), '[]'::json) as recipients`;

/** Функция, а не строка: заявки сами открывают сигналы, и при запуске ядра DANGERS_JSON здесь ещё не готов. */
const select = () => `with ${EMERGENCY_TASKS(`select e.subject_id from core.signals e where e.kind = 'emergency' and e.ended_at is null`)}
  select s.id, s.kind, s.subject_id as "subjectId", s.task_id as "taskId", t.number::int as "taskNumber", t.title,
  t.address->>'text' as "addressText", t.assignee_id as "assigneeId", s.service_id as "serviceId", v.title as "serviceName",
  greatest(s.step, 0)::int as step, s.opened_at as "openedAt", case when s.ended_at is null then s.next_at end as "nextAt",
  case when s.accepted_by is not null then json_build_object('id', s.accepted_by, 'name', (select p.name from core.people p where p.id = s.accepted_by)) end as "acceptedBy",
  s.accepted_at as "acceptedAt", s.ended_at as "endedAt", s.confirmed_at is not null as confirmed,
  case when s.kind = 'emergency' and s.ended_at is null then ${DANGERS_JSON('s.subject_id')} else '[]'::json end as dangers, s.reports, s.no_duty as "noDuty",
  s.unreached, s.handover_from is not null as handover, ${RECIPIENTS}
  from core.signals s join core.services v on v.id = s.service_id left join core.tasks t on t.id = s.task_id`;

/** Человек получил сигнал или уже принял его. */
const MINE = `(s.accepted_by = $1 or exists (select 1 from core.signal_recipients r where r.signal_id = s.id and r.person_id = $1))`;

export interface ListQuery {
  personId: string;
  /** Чьи задачи видны по праву: null — все службы; пустой список — ничьи. */
  serviceIds: string[] | null;
  mineOnly: boolean;
  ended: boolean;
  taskId: string | null;
}

export async function listSignals(db: Queryable, q: ListQuery): Promise<ListedSignal[]> {
  const { rows } = await db.query<ListedSignal>(
    `${select()} where (${MINE} or (not $2::boolean and ($3::uuid[] is null or s.service_id = any($3))))
       and ($4::uuid is null or s.task_id = $4)
       and ${q.ended ? `s.ended_at is not null order by s.ended_at desc` : `s.ended_at is null
         order by (s.accepted_by is null) desc, (s.kind = 'emergency') desc, s.opened_at`} limit $5`,
    [q.personId, q.mineOnly, q.serviceIds, q.taskId, q.ended ? 100 : 500]);
  return rows;
}

export async function getSignal(db: Queryable, id: string): Promise<ListedSignal | null> {
  const { rows } = await db.query<ListedSignal>(`${select()} where s.id = $1`, [id]);
  return rows[0] ?? null;
}
