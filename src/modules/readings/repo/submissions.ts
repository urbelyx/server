// Показания жителей: запись, список для сотрудника, решения. Без телефонов и ФИО.
import type { Queryable } from '../../../db/pool.ts';

export type SubmissionStatus = 'review' | 'accepted' | 'rejected' | 'exported' | 'replaced';

export interface NewSubmission {
  orgId: string;
  residentId: string;
  linkId: string;
  connector: string;
  meterExternalId: string;
  accountExternalId: string;
  value: string;
  previous: { value: string; readOn: string } | null;
  status: 'review' | 'accepted' | 'rejected';
  problem: string | null;
}

/** Сколько показаний житель передал за сутки — от перебора. */
export async function recentCount(db: Queryable, residentId: string): Promise<number> {
  const { rows } = await db.query(
    `select count(*)::int as n from channel.meter_submissions where resident_id = $1 and created_at > now() - interval '1 day'`,
    [residentId],
  );
  return rows[0]!.n;
}

/** Новое показание. Принятое заменяет прежнее действующее по тому же прибору (замок на прибор — без гонки двух жителей). */
export async function addSubmission(db: Queryable, s: NewSubmission): Promise<string> {
  if (s.status !== 'rejected') {
    await db.query(`select pg_advisory_xact_lock(hashtext('meter:' || $1 || ':' || $2 || ':' || $3))`, [s.orgId, s.connector, s.meterExternalId]);
    await db.query(
      `update channel.meter_submissions set status = 'replaced', decided_at = now()
       where connector = $1 and meter_external_id = $2 and status in ('review', 'accepted')`,
      [s.connector, s.meterExternalId],
    );
  }
  const { rows } = await db.query(
    `insert into channel.meter_submissions (org_id, resident_id, link_id, connector, meter_external_id, account_external_id,
       value, previous_value, previous_read_on, status, problem)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) returning id`,
    [s.orgId, s.residentId, s.linkId, s.connector, s.meterExternalId, s.accountExternalId, s.value,
      s.previous?.value ?? null, s.previous?.readOn ?? null, s.status, s.problem],
  );
  return rows[0]!.id;
}

const COLS = `s.id, s.status, s.problem, a.id as "accountId", a.number as "accountNumber",
  coalesce(h.address->>'text', '') as address, a.premise, coalesce(m.service, '') as service, m.serial_number as "serialNumber",
  trim_scale(s.value)::text as value, trim_scale(s.previous_value)::text as "previousValue", to_char(s.previous_read_on, 'YYYY-MM-DD') as "previousReadOn",
  s.created_at as "createdAt", s.export_id as "exportId", count(*) over () as total`;
const FROM = `from channel.meter_submissions s
  join integration.accounts a on a.connector = s.connector and a.external_id = s.account_external_id
  left join integration.meters m on m.connector = s.connector and m.external_id = s.meter_external_id
  left join core.house_links hl on hl.connector = a.connector and hl.external_id = a.house_external_id
  left join core.houses h on h.id = hl.house_id`;

type Row = Record<string, unknown> & { createdAt: Date; total?: string };
const item = (r: Row) => {
  const x = { ...r };
  delete x.total;
  return { ...x, premise: x.premise ?? null, serialNumber: x.serialNumber ?? null, createdAt: r.createdAt.toISOString() };
};

export async function listSubmissions(db: Queryable, q: { status?: SubmissionStatus; limit: number; offset: number }) {
  const { rows } = await db.query<Row>(
    `select ${COLS} ${FROM} where ($1::text is null or s.status = $1) order by s.created_at desc, s.id limit $2 offset $3`,
    [q.status ?? null, q.limit, q.offset],
  );
  return { items: rows.map(item), total: rows[0] ? Number(rows[0].total) : 0 };
}

export async function submissionById(db: Queryable, id: string) {
  const { rows } = await db.query<Row>(`select ${COLS} ${FROM} where s.id = $1`, [id]);
  return rows[0] ? item(rows[0]) : null;
}

/** Решение сотрудника, только из ожидаемых статусов: иначе false (кто-то успел раньше). */
export async function decideSubmission(db: Queryable, id: string, from: SubmissionStatus[], to: SubmissionStatus, by: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update channel.meter_submissions set status = $3, problem = case when $3 = 'rejected' then 'by_staff' else problem end,
       decided_at = now(), decided_by = $4
     where id = $1 and status = any($2::text[]) and export_id is null`,
    [id, from, to, by],
  );
  return (rowCount ?? 0) > 0;
}
