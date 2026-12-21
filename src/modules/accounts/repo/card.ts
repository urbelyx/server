// Карточка жителя по лицевому счёту: сборка из копии учётной системы и привязок бота.
import type { Queryable } from '../../../db/pool.ts';
import { ACCOUNT_HOUSE, SCOPE } from './search.ts';

export const money = (x: unknown) => Math.round(Number(x ?? 0) * 100) / 100;
const moneyOrNull = (x: unknown) => (x === null || x === undefined ? null : money(x));

export interface AccountHead {
  id: string;
  connector: string;
  externalId: string;
  number: string;
  houseId: string | null;
  address: string;
  premise: string | null;
  entrance: string | null;
  floor: string | null;
  active: boolean;
  serviceName: string | null;
  dataAt: string | null;
}

/** Счёт с домом и службой; вне охвата сотрудника или нет такого — null. */
export async function accountHead(db: Queryable, id: string, services: string[] | null): Promise<AccountHead | null> {
  const { rows } = await db.query(
    `select a.id, a.connector, a.external_id as "externalId", a.number, h.id as "houseId",
       coalesce(h.address->>'text', '') as address, a.premise, a.entrance, a.floor, a.active, s.title as "serviceName",
       (select max(st.last_read_at) from integration.stream_state st where st.connector = a.connector) as "dataAt"
     from integration.accounts a ${ACCOUNT_HOUSE}
     left join core.services s on s.id = h.service_id
     where a.id = $1 and ${SCOPE(2)}`,
    [id, services],
  );
  const x = rows[0];
  if (!x) return null;
  return {
    id: x.id, connector: x.connector, externalId: x.externalId, number: x.number, houseId: x.houseId ?? null,
    address: x.address, premise: x.premise ?? null, entrance: x.entrance ?? null, floor: x.floor ?? null,
    active: Boolean(x.active), serviceName: x.serviceName ?? null, dataAt: x.dataAt ? (x.dataAt as Date).toISOString() : null,
  };
}

export type Key = { connector: string; externalId: string };
type RawPhone = { number: string; kind?: string | null; actualizedOn?: string | null };

export async function contactOf(db: Queryable, k: Key) {
  const { rows } = await db.query<{ payerName: string | null; payerDeceased: boolean; phones: RawPhone[] }>(
    `select payer_name as "payerName", payer_deceased as "payerDeceased", phones from integration.contacts
     where connector = $1 and account_external_id = $2 and active`,
    [k.connector, k.externalId],
  );
  const c = rows[0];
  return {
    payerName: c?.payerName ?? null,
    payerDeceased: c?.payerDeceased ?? false,
    phones: (c?.phones ?? []).map((p) => ({ number: p.number, kind: p.kind ?? 'other', actualizedOn: p.actualizedOn ?? null })),
  };
}

/** Долг из последнего действующего снимка. */
export async function debtOf(db: Queryable, k: Key) {
  const { rows } = await db.query(
    `select s.period, d.amount, coalesce(d.overdue_months, 0) as months, to_char(d.power_off_since, 'YYYY-MM-DD') as "powerOffSince"
     from integration.debts d join integration.debt_snapshots s on s.id = d.snapshot_id
     where s.status = 'current' and s.connector = $1 and d.account_external_id = $2
     order by s.period desc limit 1`,
    [k.connector, k.externalId],
  );
  const x = rows[0];
  return x ? { period: x.period as string, amount: money(x.amount), months: Number(x.months), powerOffSince: x.powerOffSince ?? null } : null;
}

/** Квитанция последнего месяца, по которому есть действующий снимок. */
export async function receiptOf(db: Queryable, k: Key) {
  const { rows } = await db.query(
    `select s.period, r.opening_balance as o, r.charged as c, r.paid as p, r.to_pay as t, r.closing_balance as e
     from integration.receipts r join integration.receipt_snapshots s on s.id = r.snapshot_id
     where s.status = 'current' and s.connector = $1 and r.account_external_id = $2
     order by s.period desc limit 1`,
    [k.connector, k.externalId],
  );
  const x = rows[0];
  if (!x) return null;
  return {
    period: x.period as string, openingBalance: moneyOrNull(x.o), charged: moneyOrNull(x.c), paid: moneyOrNull(x.p),
    toPay: money(x.t), closingBalance: moneyOrNull(x.e),
  };
}

export async function paymentsOf(db: Queryable, k: Key) {
  const { rows } = await db.query(
    `select to_char(paid_on, 'YYYY-MM-DD') as "paidOn", amount, period, channel from integration.payments
     where connector = $1 and account_external_id = $2 order by paid_on desc, external_id desc limit 12`,
    [k.connector, k.externalId],
  );
  return rows.map((x) => ({ paidOn: x.paidOn as string, amount: money(x.amount), period: x.period ?? null, channel: x.channel ?? null }));
}

/** Действующие приборы с последним показанием — одним запросом, без запроса на каждый прибор. */
export async function metersOf(db: Queryable, k: Key) {
  const { rows } = await db.query(
    `select m.id, m.service, m.serial_number as "serialNumber", m.tariffs, to_char(m.verified_on, 'YYYY-MM-DD') as "verifiedOn",
       to_char(m.next_verification_on, 'YYYY-MM-DD') as "nextVerificationOn",
       coalesce(m.next_verification_on < current_date, false) as overdue,
       to_char(lr.read_on, 'YYYY-MM-DD') as "readOn", lr.value::text as value
     from integration.meters m
     left join lateral (select r.read_on, r.value from integration.readings r
       where r.connector = m.connector and r.meter_external_id = m.external_id
       order by r.read_on desc, coalesce(r.tariff, 0) limit 1) lr on true
     where m.connector = $1 and m.account_external_id = $2 and m.active
     order by m.service, m.serial_number`,
    [k.connector, k.externalId],
  );
  return rows.map((x) => ({
    id: x.id as string, service: x.service as string, serialNumber: x.serialNumber ?? null, verifiedOn: x.verifiedOn ?? null,
    nextVerificationOn: x.nextVerificationOn ?? null, overdue: Boolean(x.overdue), tariffs: x.tariffs ?? null,
    lastReading: x.readOn ? { readOn: x.readOn as string, value: x.value as string } : null,
  }));
}

/** Привязка счёта в боте: подтверждённая важнее ожидающей. */
export async function botLinkOf(db: Queryable, k: Key): Promise<'pending' | 'confirmed' | null> {
  const { rows } = await db.query<{ status: 'pending' | 'confirmed' }>(
    `select status from channel.account_links where connector = $1 and account_external_id = $2
       and status in ('pending', 'confirmed') order by (status = 'confirmed') desc limit 1`,
    [k.connector, k.externalId],
  );
  return rows[0]?.status ?? null;
}
