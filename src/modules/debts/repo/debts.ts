// Долги из последнего действующего снимка учётной системы: только сводки по домам и участкам.
import type { Queryable } from '../../../db/pool.ts';

/** Строки снимка с домом и участком. $1 — minMonths. Правило строк базы оставляет только свою организацию. */
export const ROWS = `with cur as (
    select id, period, read_at, connector from integration.debt_snapshots
    where status = 'current' order by period desc, read_at desc limit 1
  ), r as (
    select d.amount, coalesce(d.overdue_months, 0) as m, h.id as house_id, h.service_id,
      h.address->>'text' as address, h.address_norm, a.premise, d.power_off_since, a.id as account_id,
      (d.amount > 0 and coalesce(d.overdue_months, 0) >= $1) as debtor
    from integration.debts d join cur on d.snapshot_id = cur.id
    left join integration.accounts a on a.connector = cur.connector and a.external_id = d.account_external_id
    left join core.house_links hl on hl.connector = cur.connector and hl.external_id = a.house_external_id
    left join core.houses h on h.id = hl.house_id
  )`;

const money = (x: string | null) => Math.round(Number(x ?? 0) * 100) / 100;
interface Tot { accounts: number; amount: number }
const tot = (accounts: string | number, amount: string | null): Tot => ({ accounts: Number(accounts), amount: money(amount) });

export interface Snapshot { period: string | null; readAt: string | null }

export async function currentSnapshot(db: Queryable): Promise<Snapshot> {
  const { rows } = await db.query<{ period: string; readAt: Date }>(
    `select period, read_at as "readAt" from integration.debt_snapshots
     where status = 'current' order by period desc, read_at desc limit 1`,
  );
  const s = rows[0];
  return { period: s?.period ?? null, readAt: s ? s.readAt.toISOString() : null };
}

export async function totals(db: Queryable, minMonths: number): Promise<Record<'debtors' | 'allDebt' | 'overpaid' | 'withoutHouse', Tot>> {
  const { rows } = await db.query(
    `${ROWS} select
       count(*) filter (where debtor) as dn, sum(amount) filter (where debtor) as ds,
       count(*) filter (where amount > 0) as an, sum(amount) filter (where amount > 0) as asum,
       count(*) filter (where amount < 0) as pn, -sum(amount) filter (where amount < 0) as ps,
       count(*) filter (where debtor and house_id is null) as hn, sum(amount) filter (where debtor and house_id is null) as hs
     from r`,
    [minMonths],
  );
  const x = rows[0]!;
  return { debtors: tot(x.dn, x.ds), allDebt: tot(x.an, x.asum), overpaid: tot(x.pn, x.ps), withoutHouse: tot(x.hn, x.hs) };
}

const BUCKETS: [number, number | null][] = [[0, 0], [1, 1], [2, 2], [3, 5], [6, 11], [12, null]];

export async function byMonths(db: Queryable) {
  const { rows } = await db.query<{ b: number; n: string; s: string }>(
    `${ROWS} select case when m >= 12 then 5 when m >= 6 then 4 when m >= 3 then 3 else greatest(m, 0) end as b,
       count(*) as n, sum(amount) as s
     from r where amount > 0 group by 1`,
    [0],
  );
  return BUCKETS.map(([fromMonths, toMonths], i) => {
    const row = rows.find((x) => Number(x.b) === i);
    return { fromMonths, toMonths, ...tot(row?.n ?? 0, row?.s ?? null) };
  });
}

export async function byService(db: Queryable, minMonths: number) {
  const { rows } = await db.query<{ id: string | null; title: string | null; h: string; n: string; s: string }>(
    `${ROWS} select r.service_id as id, s.title, count(distinct r.house_id) as h, count(*) as n, sum(r.amount) as s
     from r left join core.services s on s.id = r.service_id
     where r.debtor and r.house_id is not null group by 1, 2 order by sum(r.amount) desc`,
    [minMonths],
  );
  return rows.map((x) => ({ serviceId: x.id, serviceName: x.title, houses: Number(x.h), ...tot(x.n, x.s) }));
}

export interface HouseQuery {
  minMonths: number;
  serviceId?: string;
  noService?: boolean;
  words: string[];
  sort: 'amount' | 'debtors' | 'address';
  limit: number;
  offset: number;
}

const ORDER = {
  amount: 'sum(r.amount) desc, r.address',
  debtors: 'count(*) desc, sum(r.amount) desc',
  address: 'r.address',
} as const;

export async function houses(db: Queryable, q: HouseQuery) {
  const patterns = q.words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const { rows } = await db.query(
    `${ROWS} select r.house_id as "houseId", r.address, r.service_id as "serviceId", s.title as "serviceName",
       count(*) as n, sum(r.amount) as amount, max(r.m) as "maxMonths", count(*) filter (where r.m >= 12) as "longDebtors",
       count(*) over () as total
     from r left join core.services s on s.id = r.service_id
     where r.debtor and r.house_id is not null
       and ($2::uuid is null or r.service_id = $2) and (not $3 or r.service_id is null)
       and (cardinality($4::text[]) = 0 or r.address_norm like all ($4::text[]))
     group by r.house_id, r.address, r.service_id, s.title
     order by ${ORDER[q.sort]} limit $5 offset $6`,
    [q.minMonths, q.serviceId ?? null, q.noService ?? false, patterns, q.limit, q.offset],
  );
  const items = rows.map((x) => ({
    houseId: x.houseId, address: x.address ?? '', serviceId: x.serviceId, serviceName: x.serviceName,
    debtors: Number(x.n), amount: money(x.amount), maxMonths: x.maxMonths === null ? null : Number(x.maxMonths),
    longDebtors: Number(x.longDebtors),
  }));
  return { items, total: rows[0] ? Number(rows[0].total) : 0 };
}

export interface PremiseQuery {
  minMonths: number;
  houseId?: string;
  serviceId?: string;
  words: string[];
  premise?: string;
  sort: 'amount' | 'months' | 'address';
  limit: number;
  offset: number;
}

const PREMISE_ORDER = {
  amount: 'r.amount desc, r.address, r.premise',
  months: 'r.m desc, r.amount desc',
  address: "r.address, lpad(coalesce(r.premise, ''), 10, '0')",
} as const;

export async function premises(db: Queryable, q: PremiseQuery) {
  const patterns = q.words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const { rows } = await db.query(
    `${ROWS} select r.house_id as "houseId", coalesce(r.address, '') as address, r.premise, s.title as "serviceName",
       r.amount, r.m as months, to_char(r.power_off_since, 'YYYY-MM-DD') as "powerOffSince", count(*) over () as total
     from r left join core.services s on s.id = r.service_id
     where r.debtor and ($2::uuid is null or r.house_id = $2) and ($3::uuid is null or r.service_id = $3)
       and (cardinality($4::text[]) = 0 or r.address_norm like all ($4::text[]))
       and ($5::text is null or lower(r.premise) = lower($5))
     order by ${PREMISE_ORDER[q.sort]} limit $6 offset $7`,
    [q.minMonths, q.houseId ?? null, q.serviceId ?? null, patterns, q.premise ?? null, q.limit, q.offset],
  );
  const items = rows.map((x) => ({
    houseId: x.houseId, address: x.address, premise: x.premise, serviceName: x.serviceName,
    amount: money(x.amount), months: Number(x.months), powerOffSince: x.powerOffSince ?? null,
  }));
  return { items, total: rows[0] ? Number(rows[0].total) : 0 };
}
