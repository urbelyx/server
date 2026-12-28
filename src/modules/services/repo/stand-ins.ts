import type { Queryable } from '../../../db/pool.ts';
import type { Position } from '../../rights/index.ts';

/** Замок на службу: назначения и порядок замещения одной службы меняются по очереди. */
export async function lockService(db: Queryable, serviceId: string): Promise<void> {
  await db.query(`select id from core.services where id = $1 for update`, [serviceId]);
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

/** Службы, где человек в утверждённом порядке замещения. */
export async function orderedIn(db: Queryable, personId: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(`select service_id as id from core.deputy_order where person_id = $1`, [personId]);
  return rows.map((r) => r.id);
}

/** Диспетчеры организации и кто из них на смене в момент времени. */
export async function dispatchers(db: Queryable, at: string): Promise<{ personId: string; onDuty: boolean }[]> {
  const { rows } = await db.query<{ personId: string; onDuty: boolean }>(
    `select p.id as "personId", exists (select 1 from core.duty_shifts d
       where d.person_id = p.id and d.starts_at <= $1 and d.ends_at > $1) as "onDuty"
     from core.people p where p.active and 'dispatcher' = any(p.roles) order by p.name, p.id`, [at]);
  return rows;
}
