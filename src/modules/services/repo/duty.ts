import type { Queryable } from '../../../db/pool.ts';

export interface DutyShift {
  id: string;
  serviceId: string;
  personId: string;
  startsAt: string;
  endsAt: string;
  /** Только в графике за период: переведённого в другую службу в списке сотрудников прежней уже нет. */
  personName?: string;
}

const COLS = `id, service_id as "serviceId", person_id as "personId", starts_at as "startsAt", ends_at as "endsAt"`;

/** Смены, которые пересекаются с периодом. */
export async function listShifts(db: Queryable, serviceId: string, from: string, to: string, names = false): Promise<DutyShift[]> {
  const { rows } = await db.query<DutyShift>(
    `select s.*${names ? ', p.name as "personName"' : ''} from (select ${COLS} from core.duty_shifts
       where service_id = $1 and starts_at < $3 and ends_at > $2) s
     join core.people p on p.id = s."personId" order by s."startsAt", s.id`,
    [serviceId, from, to],
  );
  return rows;
}

/** Кто дежурит в момент времени: только активные сотрудники этой службы, первым — кто заступил раньше. */
export async function onDutyAt(db: Queryable, serviceId: string, at: string): Promise<DutyShift[]> {
  const { rows } = await db.query<DutyShift>(
    `select s.id, s.service_id as "serviceId", s.person_id as "personId", s.starts_at as "startsAt",
       s.ends_at as "endsAt" from core.duty_shifts s
     join core.people p on p.id = s.person_id and p.active
     join core.service_members m on m.person_id = s.person_id and m.service_id = s.service_id
     where s.service_id = $1 and s.starts_at <= $2 and s.ends_at > $2 order by s.starts_at, s.id`,
    [serviceId, at],
  );
  return rows;
}

/** Точно такая же смена: повтор запроса после обрыва связи. */
export async function sameShift(db: Queryable, s: Omit<DutyShift, 'id'>): Promise<DutyShift | null> {
  const { rows } = await db.query<DutyShift>(
    `select ${COLS} from core.duty_shifts
     where service_id = $1 and person_id = $2 and starts_at = $3 and ends_at = $4 order by created_at limit 1`,
    [s.serviceId, s.personId, s.startsAt, s.endsAt],
  );
  return rows[0] ?? null;
}

export async function insertShift(
  db: Queryable,
  orgId: string,
  s: Omit<DutyShift, 'id'>,
): Promise<DutyShift> {
  const { rows } = await db.query<DutyShift>(
    `insert into core.duty_shifts (org_id, service_id, person_id, starts_at, ends_at)
     values ($1, $2, $3, $4, $5) returning ${COLS}`,
    [orgId, s.serviceId, s.personId, s.startsAt, s.endsAt],
  );
  return rows[0]!;
}

export async function deleteShift(db: Queryable, serviceId: string, id: string): Promise<DutyShift | null> {
  const { rows } = await db.query<DutyShift>(`delete from core.duty_shifts where id = $1 and service_id = $2 returning ${COLS}`, [id, serviceId]);
  return rows[0] ?? null;
}

export interface Span {
  startsAt: string;
  endsAt: string;
}
export type Fate = 'free' | 'same' | 'busy' | 'away';

/** Что будет с каждой сменой: стоит такая же, время занято другой сменой в любой службе, сотрудник отсутствует или свободно. */
export async function fates(db: Queryable, serviceId: string, personId: string, spans: Span[]): Promise<Fate[]> {
  const { rows } = await db.query<{ fate: Fate }>(
    `select case
       when exists (select 1 from core.duty_shifts d where d.person_id = $2 and d.service_id = $1 and d.starts_at = x.s and d.ends_at = x.e) then 'same'
       when exists (select 1 from core.absences a where a.person_id = $2 and a.starts_at < x.e and a.ends_at > x.s) then 'away'
       when exists (select 1 from core.duty_shifts d where d.person_id = $2 and d.starts_at < x.e and d.ends_at > x.s) then 'busy'
       else 'free' end as fate
     from unnest($3::timestamptz[], $4::timestamptz[]) with ordinality x(s, e, n) order by x.n`,
    [serviceId, personId, spans.map((x) => x.startsAt), spans.map((x) => x.endsAt)],
  );
  return rows.map((r) => r.fate);
}

export async function insertShifts(db: Queryable, orgId: string, serviceId: string, personId: string, spans: Span[]): Promise<void> {
  await db.query(
    `insert into core.duty_shifts (org_id, service_id, person_id, starts_at, ends_at)
     select $1, $2, $3, x.s, x.e from unnest($4::timestamptz[], $5::timestamptz[]) x(s, e)`,
    [orgId, serviceId, personId, spans.map((x) => x.startsAt), spans.map((x) => x.endsAt)],
  );
}

/** Убрать перечисленные смены человека, которые ещё не начались. Начавшиеся остаются в истории. */
export async function deleteAhead(db: Queryable, serviceId: string, personId: string, ids: string[], now: string): Promise<{ gone: Span[]; started: number }> {
  const { rows: gone } = await db.query<Span>(
    `delete from core.duty_shifts where service_id = $1 and person_id = $2 and id = any($3::uuid[]) and starts_at > $4
     returning starts_at as "startsAt", ends_at as "endsAt"`,
    [serviceId, personId, ids, now],
  );
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from core.duty_shifts where service_id = $1 and person_id = $2 and id = any($3::uuid[])`,
    [serviceId, personId, ids],
  );
  return { gone, started: rows[0]!.n };
}

/** Смены человека в этих службах, которые ещё идут или впереди. */
export async function countAhead(db: Queryable, personId: string, serviceIds: string[], now: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from core.duty_shifts where person_id = $1 and service_id = any($2::uuid[]) and ends_at > $3`,
    [personId, serviceIds, now],
  );
  return rows[0]!.n;
}

/** Человек ушёл из служб: будущие смены убрать, идущую закончить сейчас, отработанные не трогать. */
export async function endAhead(db: Queryable, personId: string, serviceIds: string[], now: string): Promise<{ removed: number; cut: number }> {
  const gone = await db.query(
    `delete from core.duty_shifts where person_id = $1 and service_id = any($2::uuid[]) and starts_at >= $3`, [personId, serviceIds, now]);
  const cut = await db.query(
    `update core.duty_shifts set ends_at = $3 where person_id = $1 and service_id = any($2::uuid[]) and starts_at < $3 and ends_at > $3`,
    [personId, serviceIds, now]);
  return { removed: gone.rowCount ?? 0, cut: cut.rowCount ?? 0 };
}
