import type { Queryable } from '../../../db/pool.ts';
import type { Position } from '../../rights/index.ts';

export interface Membership {
  serviceId: string;
  position: Position;
}

export interface Person {
  id: string;
  orgId: string;
  name: string;
  phone: string | null;
  roles: string[];
  memberships: Membership[];
  active: boolean;
  availability: 'available' | 'offline';
  specialties: string[];
  /** Где оформлен: организация из справочника; null — в своей. */
  employerId: string | null;
  createdAt: string;
}

const SELECT = `select p.id, p.org_id as "orgId", p.name, p.phone,
  p.roles, p.active, p.availability, p.specialties, p.employer_id as "employerId", p.created_at as "createdAt",
  coalesce(json_agg(json_build_object('serviceId', m.service_id, 'position', m.position))
    filter (where m.service_id is not null), '[]') as memberships
  from core.people p left join core.service_members m on m.person_id = p.id`;

export interface PeopleFilter {
  serviceIds: string[] | null;
  serviceId?: string;
  active?: boolean;
}

export async function listPeople(db: Queryable, f: PeopleFilter): Promise<Person[]> {
  const { rows } = await db.query<Person>(
    `${SELECT}
     where ($1::uuid[] is null or exists (select 1 from core.service_members x
              where x.person_id = p.id and x.service_id = any($1)))
       and ($2::uuid is null or exists (select 1 from core.service_members y
              where y.person_id = p.id and y.service_id = $2))
       and ($3::boolean is null or p.active = $3)
     group by p.id order by p.name, p.id`,
    [f.serviceIds, f.serviceId ?? null, f.active ?? null],
  );
  return rows;
}

export async function getPerson(db: Queryable, id: string): Promise<Person | null> {
  const { rows } = await db.query<Person>(`${SELECT} where p.id = $1 group by p.id`, [id]);
  return rows[0] ?? null;
}

/** Замок на сотрудника: два изменения ролей идут по очереди. */
export async function lockPerson(db: Queryable, id: string): Promise<void> {
  await db.query(`select id from core.people where id = $1 for update`, [id]);
}

export interface PersonFields {
  name?: string;
  phone?: string | null;
  roles?: string[];
  active?: boolean;
  employerId?: string | null;
}

export async function insertPerson(db: Queryable, orgId: string, f: PersonFields): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.people (org_id, name, phone, roles, employer_id) values ($1, $2, $3, $4, $5) returning id`,
    [orgId, f.name, f.phone ?? null, f.roles ?? [], f.employerId ?? null],
  );
  return rows[0]!.id;
}

export async function updatePerson(db: Queryable, id: string, f: PersonFields): Promise<void> {
  await db.query(
    `update core.people set
       name = coalesce($2, name),
       phone = case when $3 then $4 else phone end,
       roles = coalesce($5, roles),
       active = coalesce($6, active),
       employer_id = case when $7 then $8::uuid else employer_id end
     where id = $1`,
    [id, f.name ?? null, 'phone' in f, f.phone ?? null, f.roles ?? null, f.active ?? null, f.employerId !== undefined, f.employerId ?? null],
  );
}

/** Заменить места сотрудника в службах: убрать лишние, добавить новые, обновить должность. */
export async function setMemberships(db: Queryable, orgId: string, personId: string, list: Membership[]): Promise<void> {
  const ids = list.map((m) => m.serviceId);
  await db.query(`delete from core.service_members where person_id = $1 and not (service_id = any($2::uuid[]))`, [
    personId,
    ids,
  ]);
  for (const m of list) {
    await db.query(
      `insert into core.service_members (org_id, person_id, service_id, position) values ($1, $2, $3, $4)
       on conflict (person_id, service_id) do update set position = excluded.position`,
      [orgId, personId, m.serviceId, m.position],
    );
  }
}

export async function membershipOf(db: Queryable, personId: string, serviceId: string): Promise<Position | null> {
  const { rows } = await db.query<{ position: Position }>(
    `select m.position from core.service_members m join core.people p on p.id = m.person_id
     where m.person_id = $1 and m.service_id = $2 and p.active`,
    [personId, serviceId],
  );
  return rows[0]?.position ?? null;
}

/** Имена сотрудников по номерам (для подписей в истории). */
export async function namesOf(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { rows } = await db.query<{ id: string; name: string }>(`select id, name from core.people where id = any($1::uuid[])`, [ids]);
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Запись журнала об отключении: по ней видно и то отключение, после которого человека уже включили снова. */
export const TURNED_OFF = `j.object_type = 'person' and j.action = 'people.updated'
  and j.details->'before'->>'active' = 'true' and j.details->'after'->>'active' = 'false'`;

/**
 * Работает ли человек сейчас и не отключали ли его с начала этой транзакции. Строка придерживается до её конца.
 * Два запроса: после ожидания база перечитывает только саму строку, журнал остался бы прежним.
 */
export async function lockPresence(db: Queryable, id: string): Promise<'working' | 'off'> {
  const { rows } = await db.query<{ active: boolean }>(`select active from core.people where id = $1 for share`, [id]);
  if (rows[0] && !rows[0].active) return 'off';
  const { rowCount } = await db.query(`select 1 from audit.journal j where j.object_id = $1 and ${TURNED_OFF} and j.created_at >= now() limit 1`, [id]);
  return rowCount ? 'off' : 'working';
}

export interface StaffRef {
  id: string;
  roles: string[];
  position: Position | null;
}

/** Активные сотрудники службы с должностью в ней. */
export async function staffOfService(db: Queryable, serviceId: string): Promise<StaffRef[]> {
  const { rows } = await db.query<StaffRef>(
    `select p.id, p.roles, m.position from core.people p join core.service_members m on m.person_id = p.id
     where m.service_id = $1 and p.active`, [serviceId]);
  return rows;
}

/** Активные сотрудники с ролью (например, директор). */
export async function peopleWithRole(db: Queryable, role: string): Promise<StaffRef[]> {
  const { rows } = await db.query<StaffRef>(
    `select id, roles, null as position from core.people where active and $1 = any(roles)`, [role]);
  return rows;
}

export async function setAvailability(db: Queryable, id: string, availability: Person['availability']): Promise<void> {
  await db.query(`update core.people set availability = $2 where id = $1`, [id, availability]);
}

export async function setSpecialties(db: Queryable, id: string, codes: string[]): Promise<void> {
  await db.query(`update core.people set specialties = $2 where id = $1`, [id, codes]);
}
