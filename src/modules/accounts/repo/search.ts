// Поиск лицевого счёта: по номеру (точно) или по словам адреса дома и квартире.
import type { Queryable } from '../../../db/pool.ts';

export interface AccountQuery {
  number?: string;
  words: string[];
  premise?: string;
  houseId?: string;
  /** null — все службы организации, иначе только дома этих служб. */
  services: string[] | null;
  limit: number;
  offset: number;
}

/** Дом счёта в реестре Urbelyx: через связь «дом учётной системы → дом». */
export const ACCOUNT_HOUSE = `left join core.house_links hl on hl.connector = a.connector and hl.external_id = a.house_external_id
  left join core.houses h on h.id = hl.house_id`;

/** Охват сотрудника по службе дома. Счёт без дома виден только с охватом организации. */
export const SCOPE = (param: number) => `($${param}::uuid[] is null or h.service_id = any ($${param}::uuid[]))`;

export async function searchAccounts(db: Queryable, q: AccountQuery) {
  const patterns = q.words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const { rows } = await db.query(
    `select a.id, a.number, h.id as "houseId", coalesce(h.address->>'text', '') as address, a.premise, a.active,
       count(*) over () as total
     from integration.accounts a ${ACCOUNT_HOUSE}
     where ($1::text is null or a.number = $1)
       and (cardinality($2::text[]) = 0 or h.address_norm like all ($2::text[]))
       and ($3::text is null or lower(a.premise) = lower($3))
       and ($4::uuid is null or h.id = $4)
       and ${SCOPE(5)}
     order by a.active desc, h.address_norm, lpad(coalesce(a.premise, ''), 10, '0'), a.number
     limit $6 offset $7`,
    [q.number ?? null, patterns, q.premise ?? null, q.houseId ?? null, q.services, q.limit, q.offset],
  );
  const items = rows.map((x) => ({
    id: x.id as string, number: x.number as string, houseId: (x.houseId as string | null) ?? null, address: x.address as string,
    premise: (x.premise as string | null) ?? null, active: Boolean(x.active),
  }));
  return { items, total: rows[0] ? Number(rows[0].total) : 0 };
}
