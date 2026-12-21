// Что бот показывает жителю по подтверждённому счёту: адрес, долг, квитанция, сроки поверки. Без ФИО и телефонов.
import type { Queryable } from '../../../db/pool.ts';

export interface AccountSummary {
  number: string;
  address: string;
  premise: string | null;
  receipt: { period: string; toPay: string } | null;
  debt: { amount: string; months: number; powerOff: boolean } | null;
  meters: { service: string; due: string; overdue: boolean }[];
}

/** Сводка по каждому подтверждённому счёту жителя одним запросом на раздел (без запроса на каждый счёт). */
export async function confirmedSummaries(db: Queryable, residentId: string): Promise<AccountSummary[]> {
  const { rows } = await db.query(
    `with l as (select connector, account_external_id as ext from channel.account_links
       where resident_id = $1 and status = 'confirmed')
     select a.number, coalesce(h.address->>'text', '') as address, a.premise,
       (select json_build_object('period', s.period, 'toPay', r.to_pay::text) from integration.receipts r
         join integration.receipt_snapshots s on s.id = r.snapshot_id
         where s.status = 'current' and s.connector = l.connector and r.account_external_id = l.ext
         order by s.period desc limit 1) as receipt,
       (select json_build_object('amount', d.amount::text, 'months', coalesce(d.overdue_months, 0),
           'powerOff', d.power_off_since is not null) from integration.debts d
         join integration.debt_snapshots s on s.id = d.snapshot_id
         where s.status = 'current' and s.connector = l.connector and d.account_external_id = l.ext
         order by s.period desc limit 1) as debt,
       coalesce((select json_agg(json_build_object('service', m.service, 'due', to_char(m.next_verification_on, 'DD.MM.YYYY'),
           'overdue', m.next_verification_on < current_date) order by m.next_verification_on)
         from integration.meters m where m.connector = l.connector and m.account_external_id = l.ext and m.active
           and m.next_verification_on < current_date + 60), '[]'::json) as meters
     from l join integration.accounts a on a.connector = l.connector and a.external_id = l.ext
     left join core.house_links hl on hl.connector = a.connector and hl.external_id = a.house_external_id
     left join core.houses h on h.id = hl.house_id
     order by a.number`,
    [residentId],
  );
  return rows as AccountSummary[];
}
