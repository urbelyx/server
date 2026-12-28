// Кто занят делом, о котором сигнал: исполнитель, начало работы, последнее действие. Только для показа: ступени и повторы считает sweep.ts.
import type { Queryable } from '../../../db/pool.ts';
import { journalOf } from '../../../db/journal-of.ts';
import { LIVE_HELD, SUBJECT, UNDER_ALARM } from '../../dangers/index.ts';
import { PROGRESS } from './sweep.ts';

export interface Work {
  /** Предмет аварии или сама заявка — по нему список раскладывается по сигналам. */
  subject: string;
  taskId: string;
  taskNumber: number;
  serviceId: string;
  serviceName: string;
  status: string;
  assignee: { id: string; name: string } | null;
  startedAt: Date | null;
  lastActionAt: Date | null;
}

/** Ещё и сдача с возвратом: дело они не двигают, но человек, который ведёт сигнал, должен их видеть. */
const ACTIONS = [...PROGRESS, 'tasks.complete', 'tasks.return'];

const ACTIVE = `t.status in ('new', 'assigned', 'in_progress') and not t.quiet`;

/**
 * Начало остаётся на заявке и после смены исполнителя, но новый ещё не начинал: показываем его, только пока работа идёт или сдана.
 * Действие программы пишется без сотрудника и в счёт не идёт.
 */
const FIELDS = `t.id as "taskId", t.number::int as "taskNumber", t.service_id as "serviceId", v.title as "serviceName", t.status,
  case when p.id is not null then json_build_object('id', p.id, 'name', p.name) end as assignee,
  case when t.status in ('in_progress', 'done') then t.started_at end as "startedAt",
  (select max(j.created_at) from ${journalOf('task', 't.id')} j join core.people a on a.id = j.actor_id where j.action = any($3::text[])) as "lastActionAt"`;

/**
 * Заявки аварий (subjects — предметы сигналов) и сами заявки остальных сигналов (taskIds). Одним запросом на весь список: сигналов бывает
 * сотни. У аварии это заявки с незаконченной опасностью и присоединённые к ней молча: те и другие ищутся среди открытых, а не по всем годам.
 */
export async function worksOf(db: Queryable, subjects: string[], taskIds: string[]): Promise<Work[]> {
  if (!subjects.length && !taskIds.length) return [];
  const { rows } = await db.query<Work>(
    `with x as materialized (
       select t.id, ${SUBJECT} as subject from ${LIVE_HELD} where ${SUBJECT} = any($1::uuid[])
       union select t.id, ${SUBJECT} from core.tasks t where cardinality($1::uuid[]) > 0 and ${ACTIVE} and t.emergency_group = any($1::uuid[]) and ${UNDER_ALARM}
       union select t.id, t.id from core.tasks t where t.id = any($2::uuid[]) and ${ACTIVE})
     select x.subject, ${FIELDS} from x join core.tasks t on t.id = x.id join core.services v on v.id = t.service_id
       left join core.people p on p.id = t.assignee_id order by t.received_at, t.id`, [subjects, taskIds, ACTIONS]);
  return rows;
}
