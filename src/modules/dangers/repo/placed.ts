// Незаконченные опасности живых заявок вместе с местом: сравнить, о том же говорят или о другом.
import type { Queryable } from '../../../db/pool.ts';
import { EMERGENCY, whereIs, type DangerPlace } from '../../hazard/index.ts';
import { PLACE_JSON, type DangerCode } from './dangers.ts';

export interface PlacedDanger {
  id: string;
  reportId: string;
  kind: DangerCode;
  /** О людях: в другой заявке это может быть другой человек. */
  aboutPeople: boolean;
  taskId: string;
  serviceId: string;
  /** Предмет аварийного сигнала — группа или сама заявка. */
  subject: string;
  /** Заявка открыта: работа по ней ещё не сдана. */
  open: boolean;
  /** Заявка держит опасность: ещё не закрыта и не отменена. */
  live: boolean;
  houseId: string | null;
  /** Что сказано словами. */
  said: DangerPlace | null;
  /** С учётом адреса заявки. */
  where: DangerPlace | null;
}

type Row = Omit<PlacedDanger, 'where'> & { entrance: string | null; premise: string | null };

type Of = { taskId: string } | { subject: string } | { houseId: string } | { dangerId: string };

function conditionOf(of: Of): [string, string] {
  if ('taskId' in of) return [`${EMERGENCY.LIVE} and t.id`, of.taskId];
  if ('subject' in of) return [`${EMERGENCY.LIVE} and coalesce(t.emergency_group, t.id)`, of.subject];
  if ('houseId' in of) return [`${EMERGENCY.LIVE} and t.house_id`, of.houseId];
  return ['d.id', of.dangerId];
}

/**
 * Одной заявки, одной аварии (subject) или всего дома, от самой давней. Строка — обращение: у объединённой опасности их несколько.
 * По номеру опасности — все её обращения, и отменённых заявок тоже.
 */
export async function placedOf(db: Queryable, of: Of): Promise<PlacedDanger[]> {
  const [condition, value] = conditionOf(of);
  const { rows } = await db.query<Row>(
    `select d.id, r.id as "reportId", d.kind, k.about_people as "aboutPeople", t.id as "taskId", t.service_id as "serviceId", coalesce(t.emergency_group, t.id) as subject,
       t.status in ('new', 'assigned', 'in_progress') as open, ${EMERGENCY.LIVE} as live, t.house_id as "houseId", ${PLACE_JSON('r')} as said, t.address->>'entrance' as entrance, t.address->>'premise' as premise
     from core.dangers d join core.danger_kinds k on k.code = d.kind join core.danger_reports r on r.danger_id = d.id and r.left_at is null
       join core.tasks t on t.id = r.task_id
     where d.ended_at is null and ${condition} = $1 order by d.found_at, d.id, r.first_at`, [value]);
  return rows.map(({ entrance, premise, ...r }) => ({ ...r, where: whereIs(r.said, { entrance, premise }) }));
}
