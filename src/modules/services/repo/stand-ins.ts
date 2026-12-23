import type { Queryable } from '../../../db/pool.ts';
import type { Position, StandInKind } from '../../rights/index.ts';

export interface StandIn {
  id: string;
  serviceId: string;
  personId: string;
  personName: string;
  kind: StandInKind;
  state: 'planned' | 'active' | 'ended';
  startsAt: string;
  endsAt: string | null;
  reason: string;
  createdBy: string | null;
  createdAt: string;
  endedAt: string | null;
  endedBy: string | null;
  endReason: string | null;
}

const SELECT = `select s.id, s.service_id as "serviceId", s.person_id as "personId", p.name as "personName", s.kind,
  case when s.ended_at is not null or s.ends_at <= clock_timestamp() then 'ended' when s.starts_at > clock_timestamp() then 'planned' else 'active' end as state,
  s.starts_at as "startsAt", s.ends_at as "endsAt", s.reason, s.created_by as "createdBy", s.created_at as "createdAt",
  s.ended_at as "endedAt", s.ended_by as "endedBy", s.end_reason as "endReason"
  from core.stand_ins s join core.people p on p.id = s.person_id`;

/** Действует в момент $at: срок идёт, не прекращено, человек активен и состоит в службе; приёмка — только у мастера. */
const IN_FORCE = (at: string) => `s.ended_at is null and s.starts_at <= ${at} and (s.ends_at is null or s.ends_at > ${at})
  and p.active and (s.kind = 'deputy' or m.position = 'master')`;

export async function listStandIns(db: Queryable, serviceId: string, limit = 200): Promise<StandIn[]> {
  const { rows } = await db.query<StandIn>(`${SELECT} where s.service_id = $1 order by s.created_at desc, s.id limit $2`, [serviceId, limit]);
  return rows;
}

export async function getStandIn(db: Queryable, id: string): Promise<StandIn | null> {
  const { rows } = await db.query<StandIn>(`${SELECT} where s.id = $1`, [id]);
  return rows[0] ?? null;
}

/** Замок на службу: назначения и порядок замещения одной службы меняются по очереди. */
export async function lockService(db: Queryable, serviceId: string): Promise<void> {
  await db.query(`select id from core.services where id = $1 for update`, [serviceId]);
}

export type NewStandIn = Pick<StandIn, 'serviceId' | 'personId' | 'kind' | 'startsAt' | 'endsAt' | 'reason'>;

export async function insertStandIn(db: Queryable, orgId: string, by: string, s: NewStandIn): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.stand_ins (org_id, service_id, person_id, kind, starts_at, ends_at, reason, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [orgId, s.serviceId, s.personId, s.kind, s.startsAt, s.endsAt, s.reason, by],
  );
  return rows[0]!.id;
}

/** Есть ли уже такое назначение, пересекающееся по сроку. */
export async function overlaps(db: Queryable, s: NewStandIn): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from core.stand_ins where service_id = $1 and person_id = $2 and kind = $3 and ended_at is null
       and (ends_at is null or ends_at > $4) and ($5::timestamptz is null or starts_at < $5) limit 1`,
    [s.serviceId, s.personId, s.kind, s.startsAt, s.endsAt],
  );
  return rows.length > 0;
}

export async function endStandIn(db: Queryable, id: string, by: string, reason: string): Promise<void> {
  await db.query(`update core.stand_ins set ended_at = now(), ended_by = $2, end_reason = $3 where id = $1`, [id, by, reason]);
}

export interface Member {
  personId: string;
  personName: string;
  roles: string[];
  position: Position;
}

export async function membersOf(db: Queryable, serviceId: string): Promise<Member[]> {
  const { rows } = await db.query<Member>(
    `select p.id as "personId", p.name as "personName", p.roles, m.position from core.service_members m
     join core.people p on p.id = m.person_id and p.active where m.service_id = $1 order by p.name, p.id`, [serviceId]);
  return rows;
}

export interface Candidate {
  personId: string;
  personName: string;
}

/** Порядок замещения: только те, кто и сейчас активен и состоит в службе. */
export async function deputyOrder(db: Queryable, serviceId: string): Promise<Candidate[]> {
  const { rows } = await db.query<Candidate>(
    `select o.person_id as "personId", p.name as "personName" from core.deputy_order o
     join core.people p on p.id = o.person_id and p.active
     join core.service_members m on m.person_id = o.person_id and m.service_id = o.service_id and m.position <> 'chief'
     where o.service_id = $1 order by o.rank`, [serviceId]);
  return rows;
}

export async function replaceOrder(db: Queryable, orgId: string, serviceId: string, personIds: string[]): Promise<void> {
  await db.query(`delete from core.deputy_order where service_id = $1`, [serviceId]);
  await db.query(
    `insert into core.deputy_order (org_id, service_id, person_id, rank)
     select $1, $2, x.id, x.n from unnest($3::uuid[]) with ordinality as x(id, n)`, [orgId, serviceId, personIds]);
}

/** Действующие назначения службы в момент времени. */
export async function standInsAt(db: Queryable, serviceId: string, at: string): Promise<{ personId: string; personName: string; kind: StandInKind }[]> {
  const { rows } = await db.query<{ personId: string; personName: string; kind: StandInKind }>(
    `select s.person_id as "personId", p.name as "personName", s.kind from core.stand_ins s
     join core.people p on p.id = s.person_id
     join core.service_members m on m.person_id = s.person_id and m.service_id = s.service_id
     where s.service_id = $1 and ${IN_FORCE('$2')} order by s.starts_at, s.id`, [serviceId, at]);
  return rows;
}

/** Действующие назначения человека и службы, где он в утверждённом порядке замещения. */
export async function dutiesOf(db: Queryable, personId: string, at: string): Promise<{ serviceId: string; kind: StandInKind | null }[]> {
  const { rows } = await db.query<{ serviceId: string; kind: StandInKind | null }>(
    `select s.service_id as "serviceId", s.kind from core.stand_ins s
     join core.people p on p.id = s.person_id
     join core.service_members m on m.person_id = s.person_id and m.service_id = s.service_id
     where s.person_id = $1 and ${IN_FORCE('$2')}
     union
     select o.service_id, null from core.deputy_order o where o.person_id = $1`, [personId, at]);
  return rows;
}

/** Диспетчеры организации и кто из них на смене в момент времени. */
export async function dispatchers(db: Queryable, at: string): Promise<{ personId: string; onDuty: boolean }[]> {
  const { rows } = await db.query<{ personId: string; onDuty: boolean }>(
    `select p.id as "personId", exists (select 1 from core.duty_shifts d
       where d.person_id = p.id and d.starts_at <= $1 and d.ends_at > $1) as "onDuty"
     from core.people p where p.active and 'dispatcher' = any(p.roles) order by p.name, p.id`, [at]);
  return rows;
}
