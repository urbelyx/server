// Записи внешней системы по адресу дома: один физический дом бывает заведён несколькими объектами.
import type { Queryable } from '../../../db/pool.ts';

type Address = { text: string; settlement?: string | null; street?: string | null };

export interface AddressRecord {
  /** Запись самого дома, а не соседней записи того же адреса. */
  self: boolean;
  active: boolean;
  address: Address;
  /** Адрес самого дома — чтобы сверить населённый пункт. */
  houseAddress: Address;
  serviceId: string | null;
}

/** Все объекты внешних систем у дома и у домов с теми же словами адреса (улица и номер с литерой). Склеенный дом — его главный. */
export async function recordsAtAddress(db: Queryable, houseId: string): Promise<AddressRecord[]> {
  const { rows } = await db.query<AddressRecord>(
    `with me as (
       select m.id, m.address, m.address_tokens as tokens from core.houses h
       join core.houses m on m.id = coalesce(h.merged_into, h.id) where h.id = $1)
     select o.id = me.id as self, i.active, i.address, me.address as "houseAddress", o.service_id as "serviceId"
     from me
     join core.houses o on o.id = me.id
       or (cardinality(me.tokens) > 0 and o.address_tokens @> me.tokens and o.address_tokens <@ me.tokens)
     join core.house_links l on l.house_id = o.id
     join integration.houses i on i.org_id = l.org_id and i.connector = l.connector and i.external_id = l.external_id
     order by self desc, i.external_id`,
    [houseId],
  );
  return rows;
}
