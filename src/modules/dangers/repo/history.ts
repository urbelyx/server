// Что с опасностями было: по одной заявке и основания решений для её истории.
import type { Queryable } from '../../../db/pool.ts';
import type { DangerPlace } from '../../hazard/index.ts';
import { PLACE_JSON, type DangerCode, type EndedHow, type Source } from './dangers.ts';

export interface PastDanger {
  id: string;
  kind: DangerCode;
  title: string;
  foundAt: string;
  at: string;
  endedAt: string | null;
  endedHow: EndedHow | null;
  endedBy: { id: string; name: string } | null;
  basis: string | null;
  mergedInto: string | null;
  /** Обращения этой заявки о ней. */
  reports: { id: string; source: Source; said: DangerPlace | null; firstAt: string; at: string; leftAt: string | null; leftBasis: string | null }[];
}

const REPORT = `json_build_object('id', r.id, 'source', r.source, 'said', ${PLACE_JSON('r')}, 'firstAt', r.first_at, 'at', r.last_at, 'leftAt', r.left_at, 'leftBasis', r.left_basis)`;

/** Все опасности, о которых заявка говорит или говорила: сначала незаконченные, от самой страшной. */
export async function historyOf(db: Queryable, taskId: string): Promise<PastDanger[]> {
  const { rows } = await db.query<PastDanger>(
    `select d.id, d.kind, k.title, d.found_at as "foundAt", d.last_at as at, d.ended_at as "endedAt", d.ended_how as "endedHow", d.basis, d.merged_into as "mergedInto",
       case when d.ended_by is not null then json_build_object('id', d.ended_by, 'name', (select p.name from core.people p where p.id = d.ended_by)) end as "endedBy",
       json_agg(${REPORT} order by r.first_at, r.id) as reports
     from core.danger_reports r join core.dangers d on d.id = r.danger_id join core.danger_kinds k on k.code = d.kind
     where r.task_id = $1 group by d.id, k.title, k.rank order by d.ended_at is not null, k.rank, d.found_at, d.id`, [taskId]);
  return rows;
}

/** Основания по номерам: у опасности — почему её закончили, у обращения — почему оно ушло к другой. */
export async function basesOf(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query<{ id: string; basis: string }>(
    `select id, basis from core.dangers where id = any($1::uuid[]) and basis is not null
     union all select id, left_basis from core.danger_reports where id = any($1::uuid[]) and left_basis is not null`, [ids]);
  return new Map(rows.map((r) => [r.id, r.basis]));
}
