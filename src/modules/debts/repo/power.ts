// Кандидаты на отключение и подключение электроэнергии и список выданных задач.
import type { Queryable } from '../../../db/pool.ts';
import { FIELD_WORK_JSON } from '../../tasks/index.ts';
import { ROWS } from './debts.ts';

/** К отключению — долг от 3 месяцев и свет не отключён; к подключению — свет отключён, долга за прошлые месяцы нет. */
const CANDIDATE = {
  cutoff: `r.amount > 0 and r.m >= 3 and r.power_off_since is null`,
  restore: `r.power_off_since is not null and (r.m = 0 or r.amount <= 0)`,
} as const;

export async function candidates(db: Queryable, q: { kind: 'cutoff' | 'restore'; serviceId?: string; limit: number; offset: number }) {
  const { rows } = await db.query(
    `${ROWS} select r.account_id as "accountId", r.house_id as "houseId", coalesce(r.address, '') as address, r.premise,
       s.title as "serviceName", case when current_setting('app.sees_debts', true) = 'yes' then r.amount end as amount, r.m as months, to_char(r.power_off_since, 'YYYY-MM-DD') as "powerOffSince",
       (select t.number::int from core.task_field_work f join core.tasks t on t.id = f.task_id
        where f.account_id = r.account_id and f.kind = $2 and t.status in ('new', 'assigned', 'in_progress', 'done') limit 1) as "openTaskNumber",
       count(*) over () as total
     from r left join core.services s on s.id = r.service_id
     where r.account_id is not null and ${CANDIDATE[q.kind]} and ($3::uuid is null or r.service_id = $3)
     order by r.m desc, r.amount desc, r.address, r.premise limit $4 offset $5`,
    [0, q.kind, q.serviceId ?? null, q.limit, q.offset],
  );
  const items = rows.map((x) => ({
    accountId: x.accountId, houseId: x.houseId, address: x.address, premise: x.premise, serviceName: x.serviceName,
    amount: x.amount === null ? null : Math.round(Number(x.amount) * 100) / 100, months: Number(x.months), powerOffSince: x.powerOffSince, openTaskNumber: x.openTaskNumber,
  }));
  return { kind: q.kind, items, total: rows[0] ? Number(rows[0].total) : 0 };
}

export interface Account {
  id: string; houseId: string | null; address: string; premise: string | null; serviceId: string | null;
  amount: number; months: number; powerOffSince: string | null;
}

/** Помещение по служебному номеру — с долгом из последнего снимка. */
export async function accountById(db: Queryable, id: string): Promise<Account | null> {
  const { rows } = await db.query(
    `${ROWS} select r.account_id as id, r.house_id as "houseId", coalesce(r.address, '') as address, r.premise,
       r.service_id as "serviceId", r.amount, r.m as months, to_char(r.power_off_since, 'YYYY-MM-DD') as "powerOffSince"
     from r where r.account_id = $2`,
    [0, id],
  );
  const x = rows[0];
  return x ? ({ ...x, amount: Number(x.amount), months: Number(x.months) } as Account) : null;
}

const STATE = {
  open: `core.tasks.status in ('new', 'assigned', 'in_progress')`,
  reported: `f.outcome is not null and f.entered_at is null`,
  entered: `f.entered_at is not null`,
  all: 'true',
} as const;

export async function jobs(db: Queryable, q: { state: keyof typeof STATE; limit: number; offset: number; taskId?: string }) {
  const { rows } = await db.query(
    `select core.tasks.id as "taskId", core.tasks.number::int as number, core.tasks.status, core.tasks.address->>'text' as address,
       (select s.title from core.services s where s.id = core.tasks.service_id) as "serviceName",
       (select p.name from core.people p where p.id = core.tasks.assignee_id) as "assigneeName",
       core.tasks.created_at as "createdAt", ${FIELD_WORK_JSON} as "fieldWork", count(*) over () as total
     from core.tasks join core.task_field_work f on f.task_id = core.tasks.id
     where ${STATE[q.state]} and ($3::uuid is null or core.tasks.id = $3)
     order by core.tasks.created_at desc limit $1 offset $2`,
    [q.limit, q.offset, q.taskId ?? null],
  );
  const items = rows.map((x) => ({
    taskId: x.taskId, number: x.number, status: x.status, address: x.address, serviceName: x.serviceName,
    assigneeName: x.assigneeName, createdAt: new Date(x.createdAt).toISOString(), fieldWork: x.fieldWork,
  }));
  return { items, total: rows[0] ? Number(rows[0].total) : 0 };
}
