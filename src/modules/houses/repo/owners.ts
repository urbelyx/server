// Решения диспетчера «чей дом» (core.house_owners). Прежние решения не переписываются — у них появляется конец.
import type { Queryable } from '../../../db/pool.ts';
import { SAME_ADDRESS, type Address } from './standing.ts';

export interface OwnerRecord {
  id: string;
  kind: 'own' | 'partner';
  partnerId: string | null;
  partnerTitle: string | null;
  validFrom: string;
  validTo: string | null;
  basis: string;
  createdBy: string | null;
  /** Адрес дома из решения и адрес запрошенного дома — сверить населённый пункт. */
  address: Address;
  houseAddress: Address;
}

/** Решения по дому и по записям того же адреса, новые сверху. */
export async function ownersAtAddress(db: Queryable, houseId: string): Promise<OwnerRecord[]> {
  const { rows } = await db.query<OwnerRecord>(
    `${SAME_ADDRESS}
     select w.id, w.kind, w.partner_id as "partnerId", p.title as "partnerTitle", w.valid_from as "validFrom", w.valid_to as "validTo",
       w.basis, w.created_by as "createdBy", o.address, me.address as "houseAddress"
     from me cross join o join core.house_owners w on w.house_id = o.id left join core.partner_orgs p on p.id = w.partner_id
     order by w.valid_from desc, w.created_at desc`,
    [houseId],
  );
  return rows;
}

/** Два решения по одному адресу не записываются одновременно. */
export async function lockAddress(db: Queryable, houseId: string): Promise<void> {
  await db.query(
    `select pg_advisory_xact_lock(hashtextextended('house_owner:' || m.org_id::text || ':' ||
       coalesce((select string_agg(t, ' ' order by t) from unnest(m.address_tokens) t), m.id::text), 0))
     from core.houses h join core.houses m on m.id = coalesce(h.merged_into, h.id) where h.id = $1`,
    [houseId],
  );
}

export async function closeOwner(db: Queryable, id: string, at: string, by: string): Promise<void> {
  await db.query(`update core.house_owners set valid_to = $2, closed_by = $3 where id = $1`, [id, at, by]);
}

export async function insertOwner(
  db: Queryable, orgId: string,
  o: { houseId: string; kind: 'own' | 'partner'; partnerId: string | null; basis: string; validFrom: string; by: string },
): Promise<void> {
  await db.query(
    `insert into core.house_owners (org_id, house_id, kind, partner_id, basis, valid_from, created_by) values ($1, $2, $3, $4, $5, $6, $7)`,
    [orgId, o.houseId, o.kind, o.partnerId, o.basis, o.validFrom, o.by],
  );
}
