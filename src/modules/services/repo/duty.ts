import type { Queryable } from '../../../db/pool.ts';

export interface DutyShift {
  id: string;
  serviceId: string;
  personId: string;
  startsAt: string;
  endsAt: string;
}

const COLS = `id, service_id as "serviceId", person_id as "personId", starts_at as "startsAt", ends_at as "endsAt"`;

/** Смены, которые пересекаются с периодом. */
export async function listShifts(db: Queryable, serviceId: string, from: string, to: string): Promise<DutyShift[]> {
  const { rows } = await db.query<DutyShift>(
    `select ${COLS} from core.duty_shifts
     where service_id = $1 and starts_at < $3 and ends_at > $2 order by starts_at, id`,
    [serviceId, from, to],
  );
  return rows;
}

/** Кто дежурит в момент времени: только активные сотрудники, первым — кто заступил раньше. */
export async function onDutyAt(db: Queryable, serviceId: string, at: string): Promise<DutyShift[]> {
  const { rows } = await db.query<DutyShift>(
    `select s.id, s.service_id as "serviceId", s.person_id as "personId", s.starts_at as "startsAt",
       s.ends_at as "endsAt" from core.duty_shifts s
     join core.people p on p.id = s.person_id and p.active
     where s.service_id = $1 and s.starts_at <= $2 and s.ends_at > $2 order by s.starts_at, s.id`,
    [serviceId, at],
  );
  return rows;
}

/** Кто из этих людей сейчас на смене в любой службе (например, дежурный диспетчер). */
export async function onShiftOf(db: Queryable, personIds: string[], at: string): Promise<string[]> {
  if (personIds.length === 0) return [];
  const { rows } = await db.query<{ personId: string }>(
    `select distinct person_id as "personId" from core.duty_shifts
     where person_id = any($1::uuid[]) and starts_at <= $2 and ends_at > $2`,
    [personIds, at],
  );
  return rows.map((r) => r.personId);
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

export async function deleteShift(db: Queryable, serviceId: string, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`delete from core.duty_shifts where id = $1 and service_id = $2`, [id, serviceId]);
  return (rowCount ?? 0) > 0;
}
