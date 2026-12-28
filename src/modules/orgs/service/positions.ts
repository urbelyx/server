// Карточки, где роль и должность не сходятся: прав на службу у такого человека нет. Только чтение; без имён, по номерам.
import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { listPeople } from '../../people/index.ts';
import { mismatches } from '../../rights/index.ts';
import { titlesOf } from '../../services/index.ts';

export interface Mismatch {
  personId: string;
  roles: string[];
  places: string[];
  /** Роли, которые не действуют ни в одной службе. */
  idle: string[];
  /** Службы, где должность мастера или начальника есть, а роли для неё нет. */
  bare: string[];
}

export async function positionMismatches(pool: pg.Pool, orgId: string): Promise<Mismatch[]> {
  return withOrg(pool, orgId, async (db) => {
    const people = await listPeople(db, { serviceIds: null, active: true });
    const titles = await titlesOf(db, [...new Set(people.flatMap((p) => p.memberships.map((m) => m.serviceId)))]);
    const at = (id: string) => titles.get(id) ?? id;
    return people.flatMap((p) => {
      const { idle, bare } = mismatches(p.roles, p.memberships.map((m) => m.position));
      if (!idle.length && !bare.length) return [];
      return [{
        personId: p.id, roles: p.roles, idle, places: p.memberships.map((m) => `${at(m.serviceId)}: ${m.position}`),
        bare: p.memberships.filter((m) => bare.includes(m.position)).map((m) => at(m.serviceId)),
      }];
    });
  });
}
