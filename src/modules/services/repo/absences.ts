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

/** Кто из этих людей состоит в этих службах. */
export async function membersAmong(db: Queryable, personIds: string[], serviceIds: string[]): Promise<Set<string>> {
  if (personIds.length === 0 || serviceIds.length === 0) return new Set();
  const { rows } = await db.query<{ id: string }>(
    `select distinct person_id as id from core.service_members where person_id = any($1::uuid[]) and service_id = any($2::uuid[])`,
    [personIds, serviceIds],
  );
  return new Set(rows.map((r) => r.id));
}

/** Очередь изменений графика одного человека: без неё два одинаковых запроса сразу создали бы две записи. */
export async function lockSchedule(db: Queryable, personId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('schedule:' || $1, 0))`, [personId]);
}

/** Точно такая же отметка: повтор запроса после обрыва связи. */
export async function sameAbsence(db: Queryable, a: Pick<Absence, 'personId' | 'kind' | 'startsAt' | 'endsAt'>): Promise<Absence | null> {
  const { rows } = await db.query<Absence>(
    `${SELECT} where a.person_id = $1 and a.kind = $2 and a.starts_at = $3 and a.ends_at = $4 order by a.created_at limit 1`,
    [a.personId, a.kind, a.startsAt, a.endsAt],
  );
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

/** Новый конец, если запись всё ещё кончается тогда, когда видел человек. false — её уже изменили. */
export async function moveEnd(db: Queryable, id: string, expected: string, endsAt: string): Promise<boolean> {
  const { rowCount } = await db.query(`update core.absences set ends_at = $3 where id = $1 and ends_at = $2`, [id, expected, endsAt]);
  return (rowCount ?? 0) > 0;
}

export async function deleteAbsence(db: Queryable, id: string): Promise<void> {
  await db.query(`delete from core.absences where id = $1`, [id]);
}

/** Кто сейчас не может заниматься делом: отсутствие по календарю, отметка «не на связи» или учётка отключена (оба — 'offline'). */
export async function absentAt(db: Queryable, personIds: string[], at: string): Promise<Map<string, AbsenceKind | 'offline'>> {
  if (personIds.length === 0) return new Map();
  const { rows } = await db.query<{ personId: string; kind: AbsenceKind | 'offline' }>(
    `select distinct on ("personId") "personId", kind from (
       select person_id as "personId", kind, starts_at as o from core.absences
       where person_id = any($1::uuid[]) and starts_at <= $2 and ends_at > $2
       union all
       select id, 'offline', 'infinity'::timestamptz from core.people where id = any($1::uuid[]) and (availability = 'offline' or not active)
     ) x order by "personId", o`,
    [personIds, at],
  );
  return new Map(rows.map((r) => [r.personId, r.kind]));
}
