import type { Queryable } from '../../../db/pool.ts';

export interface Organization {
  id: string;
  name: string;
  createdAt: string;
}

export async function insertOrganization(db: Queryable, id: string, name: string): Promise<void> {
  await db.query(`insert into core.organizations (id, name) values ($1, $2)`, [id, name]);
}

export async function listOrganizations(db: Queryable): Promise<Organization[]> {
  const { rows } = await db.query<Organization>(
    `select id, name, created_at as "createdAt" from core.organizations order by created_at, id`,
  );
  return rows;
}
