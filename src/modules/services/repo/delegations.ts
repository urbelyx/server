// Именные полномочия (core.delegations): история не переписывается, досрочное прекращение — отметкой.
import type { Queryable } from '../../../db/pool.ts';
import { leadsAt, powerSpec, type Position } from '../../rights/index.ts';

export interface Delegation {
  id: string;
  /** null — вся организация. */
  serviceId: string | null;
  personId: string;
  personName: string;
  kind: string;
  /** Переходит заместителю начальника на время замещения. */
  toDeputy: boolean;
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

const SELECT = `select s.id, s.service_id as "serviceId", s.person_id as "personId", p.name as "personName", s.kind, s.to_deputy as "toDeputy",
  case when s.ended_at is not null or s.ends_at <= clock_timestamp() then 'ended' when s.starts_at > clock_timestamp() then 'planned' else 'active' end as state,
  s.starts_at as "startsAt", s.ends_at as "endsAt", s.reason, s.created_by as "createdBy", s.created_at as "createdAt",
  s.ended_at as "endedAt", s.ended_by as "endedBy", s.end_reason as "endReason"
  from core.delegations s join core.people p on p.id = s.person_id`;

export interface DelegationFilter {
  personId?: string;
  serviceId?: string;
  kinds?: string[];
}

export async function listDelegations(db: Queryable, f: DelegationFilter, limit: number): Promise<Delegation[]> {
  const { rows } = await db.query<Delegation>(
    `${SELECT} where ($1::uuid is null or s.person_id = $1) and ($2::uuid is null or s.service_id = $2) and ($3::text[] is null or s.kind = any($3))
     order by s.created_at desc, s.id limit $4`, [f.personId ?? null, f.serviceId ?? null, f.kinds ?? null, limit]);
  return rows;
}

export async function getDelegation(db: Queryable, id: string): Promise<Delegation | null> {
  const { rows } = await db.query<Delegation>(`${SELECT} where s.id = $1`, [id]);
  return rows[0] ?? null;
}

export type NewDelegation = Pick<Delegation, 'serviceId' | 'personId' | 'kind' | 'startsAt' | 'endsAt' | 'reason'> & { toDeputy?: boolean };

export async function insertDelegation(db: Queryable, orgId: string, by: string, s: NewDelegation): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.delegations (org_id, service_id, person_id, kind, starts_at, ends_at, reason, created_by, to_deputy)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [orgId, s.serviceId, s.personId, s.kind, s.startsAt, s.endsAt, s.reason, by, s.toDeputy ?? false],
  );
  return rows[0]!.id;
}

/** Есть ли уже такое назначение там же, пересекающееся по сроку. */
export async function overlaps(db: Queryable, s: NewDelegation): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from core.delegations where service_id is not distinct from $1::uuid and person_id = $2 and kind = $3 and ended_at is null
       and (ends_at is null or ends_at > $4) and ($5::timestamptz is null or starts_at < $5) limit 1`,
    [s.serviceId, s.personId, s.kind, s.startsAt, s.endsAt],
  );
  return rows.length > 0;
}

/** Прекратить. false — уже прекращено другим запросом: первая отметка не переписывается. */
export async function endDelegation(db: Queryable, id: string, by: string, reason: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update core.delegations set ended_at = clock_timestamp(), ended_by = $2, end_reason = $3
     where id = $1 and ended_at is null and (ends_at is null or ends_at > clock_timestamp())`, [id, by, reason]);
  return rowCount === 1;
}

export interface ActivePerson {
  personId: string;
  personName: string;
  roles: string[];
  position: Position | null;
}

/** Активный сотрудник под замком (полномочия одного человека меняются по очереди) и его должность в службе. */
export async function lockPerson(db: Queryable, personId: string, serviceId: string | null): Promise<ActivePerson | null> {
  const { rows } = await db.query<ActivePerson>(
    `select p.id as "personId", p.name as "personName", p.roles,
       (select m.position from core.service_members m where m.person_id = p.id and m.service_id = $2) as position
     from core.people p where p.id = $1 and p.active for update of p`, [personId, serviceId]);
  return rows[0] ?? null;
}

export interface HeldBy {
  toDeputy: boolean;
  personId: string;
  personName: string;
  serviceId: string | null;
  kind: string;
}

/** Действует ли вид при такой должности: замещение и приёмка — только пока человек в службе и на своей должности. */
export function fits(kind: string, position: string | null): boolean {
  const spec = powerSpec(kind);
  if (!spec) return false;
  return !spec.inService || (position !== null && (!spec.position || spec.position === position));
}

/** Действующие в момент at: у человека или в службе (вместе с полномочиями на всю организацию). */
export async function inForce(db: Queryable, who: { personId?: string; serviceId?: string }, at: string): Promise<HeldBy[]> {
  const { rows } = await db.query<HeldBy & { position: string | null }>(
    `select s.person_id as "personId", p.name as "personName", s.service_id as "serviceId", s.kind, s.to_deputy as "toDeputy", m.position
     from core.delegations s join core.people p on p.id = s.person_id and p.active
     left join core.service_members m on m.person_id = s.person_id and m.service_id = s.service_id
     where ($1::uuid is null or s.person_id = $1) and ($2::uuid is null or s.service_id = $2 or s.service_id is null)
       and s.ended_at is null and s.starts_at <= $3 and (s.ends_at is null or s.ends_at > $3)
     order by s.starts_at, s.id`, [who.personId ?? null, who.serviceId ?? null, at]);
  return rows.filter((r) => fits(r.kind, r.position)).map((r) => ({ personId: r.personId, personName: r.personName, serviceId: r.serviceId, kind: r.kind, toDeputy: r.toDeputy }));
}

/** Активные сотрудники, у кого право по роли: orgRoles — везде, serviceRoles — если состоят в службе и должность в ней роли подходит. */
export async function byRoles(
  db: Queryable, serviceId: string, permission: string, orgRoles: string[], serviceRoles: string[],
): Promise<{ personId: string; personName: string }[]> {
  const { rows } = await db.query<{ personId: string; personName: string; roles: string[]; position: Position | null }>(
    `select p.id as "personId", p.name as "personName", p.roles, m.position from core.people p
       left join core.service_members m on m.person_id = p.id and m.service_id = $1
     where p.active and (p.roles && $2::text[] or (p.roles && $3::text[] and m.person_id is not null)) order by p.name, p.id`,
    [serviceId, orgRoles, serviceRoles]);
  return rows.filter((r) => r.roles.some((x) => orgRoles.includes(x)) || leadsAt(r, permission))
    .map(({ personId, personName }) => ({ personId, personName }));
}
