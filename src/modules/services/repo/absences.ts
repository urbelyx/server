import type { Queryable } from '../../../db/pool.ts';

export type AbsenceKind = 'vacation' | 'sick' | 'business_trip' | 'day_off' | 'other';

export interface Absence {
  id: string;
  personId: string;
  personName: string;
  kind: AbsenceKind;
  startsAt: string;
  endsAt: string;
  note?: string;
  createdBy: string | null;
  createdAt: string;
}

const SELECT = `select a.id, a.person_id as "personId", p.name as "personName", a.kind, a.starts_at as "startsAt",
  a.ends_at as "endsAt", a.note, a.created_by as "createdBy", a.created_at as "createdAt"
  from core.absences a join core.people p on p.id = a.person_id`;

const clean = (a: Absence): Absence => {
  const out = { ...a };
  if (out.note == null) delete out.note;
  return out;
};

export interface AbsenceFilter {
  from: string;
  to: string;
  personId?: string;
  /** Только сотрудники этих служб; null — все. */
  serviceIds: string[] | null;
}

export async function listAbsences(db: Queryable, f: AbsenceFilter): Promise<Absence[]> {
  const { rows } = await db.query<Absence>(
    `${SELECT} where a.starts_at < $2 and a.ends_at > $1 and ($3::uuid is null or a.person_id = $3)
       and ($4::uuid[] is null or exists (select 1 from core.service_members m where m.person_id = a.person_id and m.service_id = any($4)))
     order by a.starts_at, p.name`,
    [f.from, f.to, f.personId ?? null, f.serviceIds],
  );
  return rows.map(clean);
}

export async function getAbsence(db: Queryable, id: string): Promise<Absence | null> {
  const { rows } = await db.query<Absence>(`${SELECT} where a.id = $1`, [id]);
  return rows[0] ? clean(rows[0]) : null;
}

export async function insertAbsence(
  db: Queryable, orgId: string, createdBy: string, a: Pick<Absence, 'personId' | 'kind' | 'startsAt' | 'endsAt' | 'note'>,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.absences (org_id, person_id, kind, starts_at, ends_at, note, created_by)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [orgId, a.personId, a.kind, a.startsAt, a.endsAt, a.note ?? null, createdBy],
  );
  return rows[0]!.id;
}

export async function deleteAbsence(db: Queryable, id: string): Promise<void> {
  await db.query(`delete from core.absences where id = $1`, [id]);
}

/** Кто из этих людей отсутствует в момент времени, и по какой причине. */
/** Кто сейчас не может принять задачу: отсутствие по календарю или отметка «не на связи» (kind 'offline'). */
export async function absentAt(db: Queryable, personIds: string[], at: string): Promise<Map<string, AbsenceKind | 'offline'>> {
  if (personIds.length === 0) return new Map();
  const { rows } = await db.query<{ personId: string; kind: AbsenceKind | 'offline' }>(
    `select distinct on ("personId") "personId", kind from (
       select person_id as "personId", kind, starts_at as o from core.absences
       where person_id = any($1::uuid[]) and starts_at <= $2 and ends_at > $2
       union all
       select id, 'offline', 'infinity'::timestamptz from core.people where id = any($1::uuid[]) and availability = 'offline'
     ) x order by "personId", o`,
    [personIds, at],
  );
  return new Map(rows.map((r) => [r.personId, r.kind]));
}
