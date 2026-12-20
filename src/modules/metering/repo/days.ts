// Суточные записи приборов, их прежние значения и решения инженера.
import type { Queryable } from '../../../db/pool.ts';
import type { Outcome } from '../../integration/index.ts';

export interface DayIn {
  day: string;
  system: number;
  complete: boolean;
  common: Record<string, unknown>;
  raw: Record<string, unknown>;
}

/**
 * Записать сутки. Те же значения — unchanged. Другие — прежние уходят в историю (day_revisions), счётчик растёт.
 * Блокировка строки нужна, чтобы две пачки с одними сутками не потеряли историю.
 */
export async function upsertDay(db: Queryable, orgId: string, meterId: string, d: DayIn): Promise<Outcome> {
  const { rows } = await db.query<{ id: string; same: boolean }>(
    `select id, (complete, common, raw) = ($4::boolean, $5::jsonb, $6::jsonb) as same from metering.days
     where meter_id = $1 and day = $2 and system = $3 for update`,
    [meterId, d.day, d.system, d.complete, d.common, d.raw],
  );
  const old = rows[0];
  if (old?.same) return 'unchanged';
  if (old) {
    await db.query(
      `insert into metering.day_revisions (org_id, day_id, complete, common, raw)
       select org_id, id, complete, common, raw from metering.days where id = $1`,
      [old.id],
    );
    await db.query(
      `update metering.days set complete = $2, common = $3, raw = $4, revisions = revisions + 1,
         received_at = now(), updated_at = now() where id = $1`,
      [old.id, d.complete, d.common, d.raw],
    );
    return 'updated';
  }
  await db.query(
    `insert into metering.days (org_id, meter_id, day, system, complete, common, raw) values ($1, $2, $3, $4, $5, $6, $7)`,
    [orgId, meterId, d.day, d.system, d.complete, d.common, d.raw],
  );
  return 'created';
}

export interface Decision {
  action: 'exclude' | 'include' | 'correct';
  reason: string;
  common: Record<string, unknown> | null;
  by: string;
  at: string;
}

export interface DayRow {
  id: string;
  meterId: string;
  day: string;
  system: number;
  complete: boolean;
  common: Record<string, unknown>;
  raw: Record<string, unknown>;
  receivedAt: string;
  revisions: number;
  decision: Decision | null;
}

const SELECT = `select d.id, d.meter_id as "meterId", to_char(d.day, 'YYYY-MM-DD') as day, d.system, d.complete,
  d.common, d.raw, d.received_at as "receivedAt", d.revisions,
  (select json_build_object('action', x.action, 'reason', x.reason, 'common', x.common, 'by', x.decided_by,
     'at', x.decided_at) from metering.day_decisions x where x.day_id = d.id
   order by x.decided_at desc, x.id desc limit 1) as decision
  from metering.days d`;

export async function listDayRows(db: Queryable, meterId: string, from: string, to: string): Promise<DayRow[]> {
  const { rows } = await db.query<DayRow>(
    `${SELECT} where d.meter_id = $1 and d.day between $2 and $3 order by d.day, d.system`,
    [meterId, from, to],
  );
  return rows;
}

export async function getDayRow(db: Queryable, id: string): Promise<DayRow | null> {
  const { rows } = await db.query<DayRow>(`${SELECT} where d.id = $1`, [id]);
  return rows[0] ?? null;
}

/** Системы (вводы), которые прибор когда-либо присылал. Нет ни одной — считаем одну. */
export async function systemsOf(db: Queryable, meterId: string): Promise<number[]> {
  const { rows } = await db.query<{ system: number }>(
    `select distinct system from metering.days where meter_id = $1 order by system`,
    [meterId],
  );
  return rows.length > 0 ? rows.map((r) => r.system) : [1];
}

export async function insertDecision(
  db: Queryable,
  orgId: string,
  d: { dayId: string; action: Decision['action']; reason: string; common: Record<string, unknown> | null; by: string },
): Promise<void> {
  await db.query(
    `insert into metering.day_decisions (org_id, day_id, action, reason, common, decided_by) values ($1, $2, $3, $4, $5, $6)`,
    [orgId, d.dayId, d.action, d.reason, d.common, d.by],
  );
}
