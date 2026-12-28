// Записи внешней системы по адресу дома: один физический дом бывает заведён несколькими объектами.
import type { Queryable } from '../../../db/pool.ts';

export type Address = { text: string; settlement?: string | null; street?: string | null };

export interface AddressRecord {
  houseId: string;
  /** Запись самого дома, а не соседней записи того же адреса. */
  self: boolean;
  active: boolean;
  /** Открытых лицевых счетов; null — счета из этой системы не загружены. */
  openAccounts: number | null;
  address: Address;
  /** Адрес самого дома — чтобы сверить населённый пункт. */
  houseAddress: Address;
  serviceId: string | null;
}

/** Сам дом (склеенный — его главный) и дома с теми же словами адреса: улица и номер с литерой. */
export const SAME_ADDRESS = `with me as (
    select m.id, m.address, m.address_tokens as tokens from core.houses h
    join core.houses m on m.id = coalesce(h.merged_into, h.id) where h.id = $1),
  o as (
    select x.* from me join core.houses x on x.id = me.id or x.merged_into = me.id
      or (cardinality(me.tokens) > 0 and x.address_tokens @> me.tokens and x.address_tokens <@ me.tokens))`;

/** Все объекты внешних систем по адресу дома; своя запись первой. */
export async function recordsAtAddress(db: Queryable, houseId: string): Promise<AddressRecord[]> {
  const { rows } = await db.query<AddressRecord>(
    `${SAME_ADDRESS}
     select o.id as "houseId", o.id = me.id as self, i.active, i.address, me.address as "houseAddress", o.service_id as "serviceId",
       case when exists (select 1 from integration.accounts a where a.org_id = i.org_id and a.connector = i.connector)
         then (select count(*)::int from integration.accounts a
               where a.org_id = i.org_id and a.connector = i.connector and a.house_external_id = i.external_id and a.active)
       end as "openAccounts"
     from me cross join o
     join core.house_links l on l.house_id = o.id
     join integration.houses i on i.org_id = l.org_id and i.connector = l.connector and i.external_id = l.external_id
     order by self desc, i.external_id`,
    [houseId],
  );
  return rows;
}

export type SameAddress = Pick<AddressRecord, 'self' | 'address' | 'houseAddress' | 'serviceId'> & { id: string };

/** Дома Urbelyx с тем же адресом, склеенные с ним тоже. Населённый пункт сверяет вызывающий. */
export async function sameAddress(db: Queryable, houseId: string): Promise<SameAddress[]> {
  const { rows } = await db.query<SameAddress>(
    `${SAME_ADDRESS} select o.id, o.id = me.id or o.merged_into is not distinct from me.id as self, o.address, me.address as "houseAddress",
       o.service_id as "serviceId" from me cross join o`, [houseId]);
  return rows;
}
