// Проверка личности жителя по лицевому счёту: попытки, счёт по номеру, квитанция и контакт из копии учётной системы.
import type { Queryable } from '../../../db/pool.ts';

/** Неудач за сутки: у жителя и по номеру счёта (перебор номеров с разных аккаунтов тоже упрётся). */
export async function failures(db: Queryable, residentId: string, number: string): Promise<{ resident: number; account: number }> {
  const { rows } = await db.query<{ r: string; a: string }>(
    `select count(*) filter (where resident_id = $1) as r, count(*) filter (where account_number = $2) as a
     from channel.account_checks where not ok and at > now() - interval '24 hours' and (resident_id = $1 or account_number = $2)`,
    [residentId, number],
  );
  return { resident: Number(rows[0]?.r ?? 0), account: Number(rows[0]?.a ?? 0) };
}

export async function recordCheck(db: Queryable, orgId: string, residentId: string, number: string, ok: boolean): Promise<void> {
  await db.query(`insert into channel.account_checks (org_id, resident_id, account_number, ok) values ($1, $2, $3, $4)`, [
    orgId, residentId, number.slice(0, 32), ok,
  ]);
}

export interface Candidate {
  connector: string;
  externalId: string;
  period: string | null;
  toPay: string | null;
  charged: string | null;
  /** Сумма «к оплате» не годится для проверки: ноль, переплата или такая же ещё у 4+ счетов. */
  weak: boolean;
  phoneKeys: string[];
  payerKey: string | null;
  deceased: boolean;
}

/** Действующий счёт по номеру с последней квитанцией и контактом. Номер есть у нескольких подключений — берём все. */
export async function candidates(db: Queryable, number: string): Promise<Candidate[]> {
  const { rows } = await db.query(
    `with acc as (select connector, external_id from integration.accounts where number = $1 and active),
     snap as (select distinct on (connector) id, connector, period from integration.receipt_snapshots
       where status = 'current' order by connector, period desc)
     select acc.connector, acc.external_id as "externalId", snap.period, r.to_pay::text as "toPay", r.charged::text as charged,
       (r.to_pay is null or r.to_pay <= 0 or (select count(*) from integration.receipts r2
         where r2.snapshot_id = r.snapshot_id and r2.to_pay = r.to_pay) >= 5) as weak,
       coalesce(c.phone_keys, '{}') as "phoneKeys", case when c.active then md5(coalesce(c.payer_name, '')) end as "payerKey",
       coalesce(c.payer_deceased, false) as deceased
     from acc left join snap on snap.connector = acc.connector
     left join integration.receipts r on r.snapshot_id = snap.id and r.account_external_id = acc.external_id
     left join integration.contacts c on c.connector = acc.connector and c.account_external_id = acc.external_id and c.active`,
    [number],
  );
  return rows as Candidate[];
}

/** Период последней действующей квитанции (чтобы назвать месяц, даже если номер счёта неверный). */
export async function latestReceiptPeriod(db: Queryable): Promise<string | null> {
  const { rows } = await db.query<{ period: string }>(
    `select period from integration.receipt_snapshots where status = 'current' order by period desc limit 1`,
  );
  return rows[0]?.period ?? null;
}
