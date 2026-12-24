// Опасности аварийного сигнала: для карточки и для решения человека.
import type { Queryable } from '../../../db/pool.ts';
import { LIVE_HELD, PLACE_JSON, SUBJECT, type DangerCode, type Source } from '../../dangers/index.ts';
import type { DangerPlace } from '../../hazard/index.ts';

export interface HeldReport {
  id: string;
  taskId: string;
  taskNumber: number;
  source: Source;
  serviceId: string;
  assigneeId: string | null;
  /** Место словами обращения. */
  said: DangerPlace | null;
  /** Подъезд и квартира из адреса заявки. */
  address: { entrance: string | null; premise: string | null };
  firstAt: string;
  at: string;
}

export interface HeldDanger {
  id: string;
  kind: DangerCode;
  title: string;
  foundAt: string;
  at: string;
  reports: HeldReport[];
}

const REPORT = `json_build_object('id', r.id, 'taskId', t.id, 'taskNumber', t.number, 'source', r.source, 'serviceId', t.service_id, 'assigneeId', t.assignee_id,
  'said', ${PLACE_JSON('r')}, 'address', json_build_object('entrance', t.address->>'entrance', 'premise', t.address->>'premise'), 'firstAt', r.first_at, 'at', r.last_at)`;

/** Опасности всех действующих аварий, от самой страшной, по предмету сигнала. Незаконченных опасностей единицы: дешевле один раз на весь список. */
export const HELD_BY_SUBJECT = `(select x.subject, json_agg(json_build_object('id', x.id, 'kind', x.kind, 'title', x.title, 'foundAt', x.found_at, 'at', x.last_at,
    'reports', x.reports) order by x.rank, x.found_at, x.id) as dangers
  from (select ${SUBJECT} as subject, h.id, h.kind, k.title, k.rank, h.found_at, h.last_at, json_agg(${REPORT} order by r.first_at, r.id) as reports
    from ${LIVE_HELD} join core.danger_reports r on r.id = h.report_id join core.danger_kinds k on k.code = h.kind
    group by 1, h.id, h.kind, k.title, k.rank, h.found_at, h.last_at) x group by x.subject)`;

export interface OpenLine {
  id: string;
  kind: DangerCode;
  at: string;
  taskIds: string[];
}

/** Незаконченные опасности аварии — под блокировкой до конца транзакции. Заявки аварии уже заняты: новых слов в них не появится. */
export async function lockDangers(db: Queryable, subjectId: string): Promise<OpenLine[]> {
  await db.query(
    `select 1 from core.dangers d where d.id in (select h.id from ${LIVE_HELD} where ${SUBJECT} = $1) order by d.id for update of d`, [subjectId]);
  const { rows } = await db.query<OpenLine>(
    `select h.id, h.kind, h.last_at as at, array_agg(distinct t.id) as "taskIds" from ${LIVE_HELD} join core.danger_kinds k on k.code = h.kind
     where ${SUBJECT} = $1 group by h.id, h.kind, h.last_at, k.rank, h.found_at order by k.rank, h.found_at, h.id`, [subjectId]);
  return rows;
}
