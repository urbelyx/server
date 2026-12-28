import type { Queryable } from '../../../db/pool.ts';

export interface Approver {
  id: string;
  name: string;
  roles: string[];
  /** Служба, где он начальник, общая с сотрудником; null — права на всю организацию. */
  serviceTitle: string | null;
}

/** Кандидаты подтверждать телефон: начальники служб сотрудника и люди с правами на всю организацию. */
export async function approverCandidates(db: Queryable, personId: string): Promise<Approver[]> {
  const { rows } = await db.query<Approver>(
    `select p.id, p.name, p.roles, s.title as "serviceTitle"
     from core.service_members mine
       join core.service_members m on m.service_id = mine.service_id and m.position = 'chief'
       join core.people p on p.id = m.person_id and p.active
       join core.services s on s.id = m.service_id
     where mine.person_id = $1 and p.id <> $1
     union all
     select p.id, p.name, p.roles, null from core.people p
     where p.active and p.id <> $1 and p.roles && array['admin', 'personnel']::text[]`,
    [personId],
  );
  return rows;
}
