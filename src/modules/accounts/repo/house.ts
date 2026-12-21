// Карточка дома и задачи для карточек. Без личных данных: только счёты, суммы, приборы, задачи.
import type { Queryable } from '../../../db/pool.ts';
import { money } from './card.ts';

export interface CardTask {
  id: string;
  number: number | null;
  title: string;
  status: string;
  createdAt: string;
}

/** Последние 10 задач по дому (и помещению, если задано). */
export async function tasksOf(db: Queryable, houseId: string, premise: string | null): Promise<CardTask[]> {
  const { rows } = await db.query(
    `select id, number, title, status, created_at as "createdAt" from core.tasks
     where house_id = $1 and ($2::text is null or lower(address->>'premise') = lower($2))
     order by received_at desc limit 10`,
    [houseId, premise],
  );
  return rows.map((x) => ({
    id: x.id as string, number: x.number === null ? null : Number(x.number), title: x.title as string,
    status: x.status as string, createdAt: (x.createdAt as Date).toISOString(),
  }));
}

/** Дом с цифрами одним запросом; вне охвата или нет — null. */
export async function houseHead(db: Queryable, houseId: string, services: string[] | null) {
  const { rows } = await db.query(
    `with links as (select connector, external_id from core.house_links where house_id = $1),
     acc as (select a.connector, a.external_id from integration.accounts a
       join links l on l.connector = a.connector and l.external_id = a.house_external_id where a.active),
     cur as (select id, connector from integration.debt_snapshots where status = 'current'),
     dbt as (select count(*) as n, coalesce(sum(d.amount), 0) as s from integration.debts d
       join cur on cur.id = d.snapshot_id join acc on acc.connector = cur.connector and acc.external_id = d.account_external_id
       where d.amount > 0 and coalesce(d.overdue_months, 0) >= 1)
     select h.id, coalesce(h.address->>'text', '') as address, s.title as "serviceName", h.floors, h.entrances,
       h.built_year as "builtYear", (select count(*) from acc) as accounts, dbt.n as "debtAccounts", dbt.s as "debtAmount",
       (select count(*) from integration.meters m join acc on acc.connector = m.connector and acc.external_id = m.account_external_id
         where m.active and m.next_verification_on < current_date) as "metersOverdue",
       (select count(*) from core.tasks t where t.house_id = h.id and t.status in ('new', 'assigned', 'in_progress')
         and not t.quiet) as "openTasks"
     from core.houses h left join core.services s on s.id = h.service_id cross join dbt
     where h.id = $1 and ($2::uuid[] is null or h.service_id = any ($2::uuid[]))`,
    [houseId, services],
  );
  const x = rows[0];
  if (!x) return null;
  return {
    id: x.id as string, address: x.address as string, serviceName: x.serviceName ?? null, floors: x.floors ?? null,
    entrances: x.entrances ?? null, builtYear: x.builtYear ?? null, accounts: Number(x.accounts),
    debtors: { accounts: Number(x.debtAccounts), amount: money(x.debtAmount) },
    metersOverdue: Number(x.metersOverdue), openTasks: Number(x.openTasks),
  };
}
