// Привязки для сотрудника: список с адресом и номером счёта (без телефонов и сумм).
import type { Queryable } from "../../../db/pool.ts";
import type { LinkStatus } from "./account-links.ts";

const COLS = `l.id, l.status, l.method, l.reason, a.id as "accountId", a.number as "accountNumber",
  coalesce(h.address->>'text', '') as address, a.premise, r.name as "residentName", l.created_at as "createdAt",
  l.decided_at as "decidedAt", count(*) over () as total`;

const FROM = `from channel.account_links l
  join channel.residents r on r.id = l.resident_id
  join integration.accounts a on a.connector = l.connector and a.external_id = l.account_external_id
  left join core.house_links hl on hl.connector = a.connector and hl.external_id = a.house_external_id
  left join core.houses h on h.id = hl.house_id`;

type Row = Record<string, unknown> & {
  createdAt: Date;
  decidedAt: Date | null;
  total?: string;
};
const item = (r: Row) => {
  const x = { ...r };
  delete x.total;
  return {
    ...x,
    premise: x.premise ?? null,
    residentName: x.residentName ?? null,
    createdAt: x.createdAt.toISOString(),
    decidedAt: x.decidedAt ? x.decidedAt.toISOString() : null,
  };
};

export async function listLinks(
  db: Queryable,
  q: { status?: LinkStatus; limit: number; offset: number },
) {
  const { rows } = await db.query<Row>(
    `select ${COLS} ${FROM} where ($1::text is null or l.status = $1) order by l.created_at desc, l.id limit $2 offset $3`,
    [q.status ?? null, q.limit, q.offset],
  );
  return { items: rows.map(item), total: rows[0] ? Number(rows[0].total) : 0 };
}

export async function linkById(db: Queryable, id: string) {
  const { rows } = await db.query<Row>(
    `select ${COLS} ${FROM} where l.id = $1`,
    [id],
  );
  return rows[0] ? item(rows[0]) : null;
}

/** Отказ сотрудника за последние 30 дней, после которого житель не привязал счёт заново. */
export async function recentlyRejected(
  db: Queryable,
  residentId: string,
): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from channel.account_links where resident_id = $1 and status = 'rejected' and decided_at > now() - interval '30 days'
       and not exists (select 1 from channel.account_links x where x.resident_id = $1 and x.status in ('pending', 'confirmed'))
     limit 1`,
    [residentId],
  );
  return rows.length > 0;
}
