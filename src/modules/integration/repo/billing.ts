// Копия расчётов по лицевым счетам: оплаты, показания, контакты плательщиков. Ключ — подключение + ключ записи.
import type { Queryable } from '../../../db/pool.ts';

type Outcome = 'created' | 'updated' | 'unchanged';
export interface RowKey {
  orgId: string;
  connector: string;
  readAt: string;
}

const outcome = (r?: { created: boolean }): Outcome => (!r ? 'unchanged' : r.created ? 'created' : 'updated');

export interface PaymentRow {
  externalId: string;
  accountExternalId: string;
  paidOn: string;
  amount: string;
  period: string | null;
  channel: string | null;
}

/** Оплата: пачка, прочитанная раньше принятой, запись не трогает; без изменений — «unchanged». */
export async function upsertPayment(db: Queryable, k: RowKey, p: PaymentRow): Promise<Outcome> {
  const { rows } = await db.query<{ created: boolean }>(
    `insert into integration.payments as cur
       (org_id, connector, external_id, account_external_id, paid_on, amount, period, channel, read_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (org_id, connector, external_id) do update set
       account_external_id = excluded.account_external_id, paid_on = excluded.paid_on, amount = excluded.amount,
       period = excluded.period, channel = excluded.channel, read_at = excluded.read_at, updated_at = now()
     where (excluded.read_at >= cur.read_at or cur.read_at > now())
       and (cur.account_external_id, cur.paid_on, cur.amount, cur.period, cur.channel)
         is distinct from (excluded.account_external_id, excluded.paid_on, excluded.amount, excluded.period, excluded.channel)
     returning (xmax = 0) as created`,
    [k.orgId, k.connector, p.externalId, p.accountExternalId, p.paidOn, p.amount, p.period, p.channel, k.readAt],
  );
  return outcome(rows[0]);
}

export interface ReadingRow {
  externalId: string;
  meterExternalId: string;
  accountExternalId: string;
  readOn: string;
  period: string | null;
  value: string;
  consumption: string | null;
  inputType: string | null;
  tariff: number | null;
}

export async function upsertReading(db: Queryable, k: RowKey, r: ReadingRow): Promise<Outcome> {
  const { rows } = await db.query<{ created: boolean }>(
    `insert into integration.readings as cur (org_id, connector, external_id, meter_external_id, account_external_id,
       read_on, period, value, consumption, input_type, tariff, read_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $12, $11)
     on conflict (org_id, connector, external_id) do update set
       meter_external_id = excluded.meter_external_id, account_external_id = excluded.account_external_id,
       read_on = excluded.read_on, period = excluded.period, value = excluded.value,
       consumption = excluded.consumption, input_type = excluded.input_type, tariff = excluded.tariff,
       read_at = excluded.read_at, updated_at = now()
     where (excluded.read_at >= cur.read_at or cur.read_at > now())
       and (cur.meter_external_id, cur.account_external_id, cur.read_on, cur.period, cur.value, cur.consumption, cur.input_type,
         cur.tariff) is distinct from (excluded.meter_external_id, excluded.account_external_id, excluded.read_on,
         excluded.period, excluded.value, excluded.consumption, excluded.input_type, excluded.tariff)
     returning (xmax = 0) as created`,
    [k.orgId, k.connector, r.externalId, r.meterExternalId, r.accountExternalId, r.readOn, r.period, r.value, r.consumption,
      r.inputType, k.readAt, r.tariff],
  );
  return outcome(rows[0]);
}

export interface ContactRow {
  accountExternalId: string;
  payerName: string | null;
  payerDeceased: boolean;
  phones: unknown[];
  phoneKeys: string[];
}

/** Контакт плательщика (личные данные). full_mark — метка полного списка, по ней снимаются пропавшие. */
export async function upsertContact(db: Queryable, k: RowKey & { fullMark: string | null }, c: ContactRow): Promise<Outcome> {
  const { rows } = await db.query<{ created: boolean; changed: boolean }>(
    `with old as (select row(payer_name, payer_deceased, phones, active)::text as d from integration.contacts
                  where org_id = $1 and connector = $2 and account_external_id = $3)
     insert into integration.contacts as cur
       (org_id, connector, account_external_id, payer_name, payer_deceased, phones, phone_keys, active, full_mark, read_at)
     values ($1, $2, $3, $4, $9, $5::jsonb, $6, true, $7, $8)
     on conflict (org_id, connector, account_external_id) do update set
       payer_name = excluded.payer_name, payer_deceased = excluded.payer_deceased, phones = excluded.phones,
       phone_keys = excluded.phone_keys, active = true,
       full_mark = coalesce(excluded.full_mark, cur.full_mark), read_at = excluded.read_at,
       updated_at = case when (cur.payer_name, cur.payer_deceased, cur.phones, cur.active) is distinct from
         (excluded.payer_name, excluded.payer_deceased, excluded.phones, true) then now() else cur.updated_at end
     where excluded.read_at >= cur.read_at or cur.read_at > now()
     returning (xmax = 0) as created,
       (select d from old) is distinct from row(payer_name, payer_deceased, phones, active)::text as changed`,
    [k.orgId, k.connector, c.accountExternalId, c.payerName, JSON.stringify(c.phones), c.phoneKeys, k.fullMark, k.readAt,
      c.payerDeceased],
  );
  const r = rows[0];
  if (!r) return 'unchanged';
  return r.created ? 'created' : r.changed ? 'updated' : 'unchanged';
}

/** После полного списка контактов: пропавшие снимаются, их телефоны стираются (личные данные не копим). */
export async function deactivateContacts(db: Queryable, m: { orgId: string; connector: string; mark: string; readAt: string }): Promise<number> {
  const { rowCount } = await db.query(
    `update integration.contacts set active = false, payer_name = null, payer_deceased = false, phones = '[]'::jsonb, phone_keys = '{}', updated_at = now()
     where org_id = $1 and connector = $2 and active and full_mark is distinct from $3 and (read_at <= $4 or read_at > now())`,
    [m.orgId, m.connector, m.mark, m.readAt],
  );
  return rowCount ?? 0;
}
