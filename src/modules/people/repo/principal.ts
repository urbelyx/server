import type { Queryable } from '../../../db/pool.ts';
import type { Position, Principal } from '../../rights/index.ts';

interface Row {
  id: string;
  org_id: string;
  name: string;
  roles: string[];
  login: string | null;
  memberships: { serviceId: string; serviceName: string; position: Position }[];
}

/** Активный сотрудник с ролями и местами в службах. Вызывается внутри организации (правило строк базы). */
export async function findPrincipal(
  db: Queryable,
  personId: string,
): Promise<Omit<Principal, 'sessionId' | 'mustChangePassword'> | null> {
  const { rows } = await db.query<Row>(
    `select p.id, p.org_id, p.name, p.roles, (select c.login from auth.credentials c where c.person_id = p.id) as login,
       coalesce(json_agg(json_build_object('serviceId', m.service_id, 'serviceName', s.title, 'position', m.position))
         filter (where m.service_id is not null), '[]') as memberships
     from core.people p left join core.service_members m on m.person_id = p.id
       left join core.services s on s.id = m.service_id
     where p.id = $1 and p.active
     group by p.id`,
    [personId],
  );
  const r = rows[0];
  return r ? { userId: r.id, orgId: r.org_id, name: r.name, login: r.login, roles: r.roles, memberships: r.memberships } : null;
}
