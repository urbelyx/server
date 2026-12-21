// Файлы показаний: что попадает в файл, запись файла, решения сотрудника.
import type { Queryable } from '../../../db/pool.ts';

export interface Candidate {
  id: string;
  meterExternalId: string;
  digits: number | null;
  value: string;
  readOn: string;
  active: boolean;
  tariffs: number | null;
  nextVerificationOn: string | null;
  lastValue: string | null;
}

/** Принятые показания с текущим состоянием прибора (оно могло измениться после приёма). */
export async function acceptedForExport(db: Queryable, tz: string): Promise<Candidate[]> {
  const { rows } = await db.query<Candidate>(
    `select s.id, s.meter_external_id as "meterExternalId", m.digits, trim_scale(s.value)::text as value,
       to_char(s.created_at at time zone $1, 'YYYY-MM-DD') as "readOn", coalesce(m.active, false) as active, m.tariffs,
       to_char(m.next_verification_on, 'YYYY-MM-DD') as "nextVerificationOn",
       (select trim_scale(r.value)::text from integration.readings r where r.connector = s.connector and r.meter_external_id = s.meter_external_id
         order by r.read_on desc, r.external_id desc limit 1) as "lastValue"
     from channel.meter_submissions s
     left join integration.meters m on m.connector = s.connector and m.external_id = s.meter_external_id
     where s.status = 'accepted' order by s.meter_external_id for update of s`,
    [tz],
  );
  return rows;
}

export async function rejectStale(db: Queryable, id: string, problem: string): Promise<void> {
  await db.query(`update channel.meter_submissions set status = 'rejected', problem = $2, decided_at = now() where id = $1`, [id, problem]);
}

export async function todaySeq(db: Queryable, tz: string): Promise<number> {
  const { rows } = await db.query(
    `select count(*)::int + 1 as n from integration.readings_exports where (created_at at time zone $1)::date = (now() at time zone $1)::date`,
    [tz],
  );
  return rows[0]!.n;
}

export async function insertExport(db: Queryable, e: { orgId: string; fileName: string; body: string; sha256: string; ids: string[]; by: string }) {
  const { rows } = await db.query(
    `insert into integration.readings_exports (org_id, file_name, body, sha256, rows, status, created_by)
     values ($1, $2, $3, $4, $5, 'built', $6) returning id`,
    [e.orgId, e.fileName, e.body, e.sha256, e.ids.length, e.by],
  );
  await db.query(
    `update channel.meter_submissions set status = 'exported', export_id = $1, decided_at = now(), decided_by = $3 where id = any($2::uuid[])`,
    [rows[0]!.id, e.ids, e.by],
  );
  return rows[0]!.id as string;
}

const COLS = `e.id, e.status, e.rows, e.file_name as "fileName", e.sha256, e.created_at as "createdAt", c.name as "createdByName",
  e.decided_at as "decidedAt", d.name as "decidedByName", e.note, count(*) over () as total`;
const FROM = `from integration.readings_exports e
  left join core.people c on c.id = e.created_by left join core.people d on d.id = e.decided_by`;
type Row = Record<string, unknown> & { createdAt: Date; decidedAt: Date | null; total?: string };
const item = (r: Row) => {
  const x = { ...r };
  delete x.total;
  return { ...x, createdByName: x.createdByName ?? null, decidedByName: x.decidedByName ?? null, note: x.note ?? null,
    createdAt: r.createdAt.toISOString(), decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null };
};

export async function listExports(db: Queryable, q: { limit: number; offset: number }) {
  const { rows } = await db.query<Row>(`select ${COLS} ${FROM} order by e.created_at desc, e.id limit $1 offset $2`, [q.limit, q.offset]);
  return { items: rows.map(item), total: rows[0] ? Number(rows[0].total) : 0 };
}

export async function exportById(db: Queryable, id: string) {
  const { rows } = await db.query<Row>(`select ${COLS} ${FROM} where e.id = $1`, [id]);
  return rows[0] ? item(rows[0]) : null;
}

export async function exportFile(db: Queryable, id: string): Promise<{ fileName: string; body: string } | null> {
  const { rows } = await db.query<{ fileName: string; body: string }>(`select file_name as "fileName", body from integration.readings_exports where id = $1`, [id]);
  return rows[0] ?? null;
}

/** Отметка сотрудника по собранному файлу. Отброшенный файл возвращает свои показания в «принятые». */
export async function decideExport(db: Queryable, id: string, to: 'checked' | 'discarded', by: string, note: string | null): Promise<boolean> {
  const { rowCount } = await db.query(
    `update integration.readings_exports set status = $2, decided_at = now(), decided_by = $3, note = $4 where id = $1 and status = 'built'`,
    [id, to, by, note],
  );
  if (!rowCount) return false;
  if (to === 'discarded') {
    await db.query(
      `update channel.meter_submissions s set status = 'accepted', export_id = null, decided_at = now(), decided_by = $2
       where s.export_id = $1 and not exists (select 1 from channel.meter_submissions x where x.connector = s.connector
         and x.meter_external_id = s.meter_external_id and x.status in ('review', 'accepted'))`,
      [id, by],
    );
    await db.query(`update channel.meter_submissions set status = 'replaced', export_id = null where export_id = $1`, [id]);
  }
  return true;
}
