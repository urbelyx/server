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

/**
 * Порядок чтения задан (offset 0): заявки дома или заявка, их обращения, опасность каждого — и наоборот, если известна авария. Сама база
 * считает, что обращений у дома единицы, и на каждое перечитывала все заявки дома: при 500 звонках об одной аварии — 250 тысяч строк на звонок.
 */
const DANGERS = (where: string) => `(select * from core.dangers where ended_at is null and ${where} offset 0) d`;
const REPORTS = (where: string) => `(select * from core.danger_reports where left_at is null and ${where} offset 0) r`;
const TASKS = (where: string) => `(select * from core.tasks t where ${where} offset 0) t`;
const FROM_TASKS = (where: string) =>
  `${TASKS(`${EMERGENCY.LIVE} and ${where}`)} join lateral ${REPORTS('task_id = t.id')} on true join lateral ${DANGERS('id = r.danger_id')} on true`;
const FROM_DANGERS = (danger: string, task: string) =>
  `${DANGERS(danger)} join lateral ${REPORTS('danger_id = d.id')} on true join lateral ${TASKS(`t.id = r.task_id and ${task}`)} on true`;

function sourceOf(of: Of): [string, string] {
  if ('taskId' in of) return [FROM_TASKS('t.id = $1'), of.taskId];
  if ('houseId' in of) return [FROM_TASKS('t.house_id = $1'), of.houseId];
  if ('subject' in of) return [FROM_DANGERS('true', `${EMERGENCY.LIVE} and coalesce(t.emergency_group, t.id) = $1`), of.subject];
  return [FROM_DANGERS('id = $1', 'true'), of.dangerId];
}

/**
 * Одной заявки, одной аварии (subject) или всего дома, от самой давней. Строка — обращение: у объединённой опасности их несколько.
 * По номеру опасности — все её обращения, и отменённых заявок тоже.
 */
export async function placedOf(db: Queryable, of: Of): Promise<PlacedDanger[]> {
  const [source, value] = sourceOf(of);
  const { rows } = await db.query<Row>(
    `select d.id, r.id as "reportId", d.kind, k.about_people as "aboutPeople", t.id as "taskId", t.service_id as "serviceId", coalesce(t.emergency_group, t.id) as subject,
       t.status in ('new', 'assigned', 'in_progress') as open, ${EMERGENCY.LIVE} as live, t.house_id as "houseId", ${PLACE_JSON('r')} as said, t.address->>'entrance' as entrance, t.address->>'premise' as premise
     from ${source} join core.danger_kinds k on k.code = d.kind order by d.found_at, d.id, r.first_at`, [value]);
  return rows.map(({ entrance, premise, ...r }) => ({ ...r, where: whereIs(r.said, { entrance, premise }) }));
}
