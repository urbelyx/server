// События «прибор молчит» (metering.outages) и сведения о молчании приборов подключения.
import type { Queryable } from '../../../db/pool.ts';

export interface Silence {
  meterId: string;
  /** Последние сутки с записью; нет записей — null. */
  lastDay: string | null;
  checkedFrom: string;
  checkedTo: string;
  /** Сколько суток подряд до конца перечитанного окна нет ни одной записи. */
  silentDays: number;
}

/** Молчание всех действующих приборов подключения, у которых уже есть перечитанное окно. */
export async function silenceOf(db: Queryable, connector: string): Promise<Silence[]> {
  const { rows } = await db.query<Silence>(
    `select m.id as "meterId", to_char(l.last_day, 'YYYY-MM-DD') as "lastDay",
       to_char(m.checked_from, 'YYYY-MM-DD') as "checkedFrom", to_char(m.checked_to, 'YYYY-MM-DD') as "checkedTo",
       greatest(0, m.checked_to - greatest(coalesce(l.last_day, m.checked_from - 1), m.checked_from - 1))::int as "silentDays"
     from metering.meters m
     left join lateral (select max(day) as last_day from metering.days d where d.meter_id = m.id) l on true
     where m.connector = $1 and m.active and m.checked_to is not null`,
    [connector],
  );
  return rows;
}

export interface OutageRow {
  id: string;
  kind: 'single' | 'mass';
  meterId: string | null;
  meters: number;
  startedDay: string;
  endedDay: string | null;
  missingDays: number;
  taskId: string | null;
}

const SELECT = `select o.id, o.kind, o.meter_id as "meterId", o.meters, to_char(o.started_day, 'YYYY-MM-DD') as "startedDay",
  to_char(o.ended_day, 'YYYY-MM-DD') as "endedDay", o.missing_days as "missingDays", o.task_id as "taskId"
  from metering.outages o`;

export async function openOutages(db: Queryable, connector: string): Promise<OutageRow[]> {
  const { rows } = await db.query<OutageRow>(`${SELECT} where o.connector = $1 and o.ended_day is null for update`, [connector]);
  return rows;
}

export async function listOutages(db: Queryable, open: boolean | undefined): Promise<(OutageRow & { houseId: string | null })[]> {
  const { rows } = await db.query<OutageRow & { houseId: string | null }>(
    `${SELECT.replace('from metering.outages o', `, (select l.house_id from metering.meter_links l
        where l.meter_id = o.meter_id and l.valid_to is null) as "houseId" from metering.outages o`)}
     where ($1::boolean is null or $1 = (o.ended_day is null))
     order by o.ended_day is null desc, o.started_day desc limit 1000`,
    [open ?? null],
  );
  return rows;
}

export async function insertOutage(
  db: Queryable,
  orgId: string,
  o: { connector: string; kind: 'single' | 'mass'; meterId: string | null; meters: number; startedDay: string; missingDays: number },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into metering.outages (org_id, connector, kind, meter_id, meters, started_day, missing_days)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [orgId, o.connector, o.kind, o.meterId, o.meters, o.startedDay, o.missingDays],
  );
  return rows[0]!.id;
}

export async function updateOutage(db: Queryable, id: string, c: { meters?: number; missingDays: number }): Promise<void> {
  await db.query(
    `update metering.outages set missing_days = $2, meters = coalesce($3, meters), updated_at = now() where id = $1`,
    [id, c.missingDays, c.meters ?? null],
  );
}

export async function closeOutage(db: Queryable, id: string, endedDay: string): Promise<void> {
  await db.query(`update metering.outages set ended_day = $2, updated_at = now() where id = $1`, [id, endedDay]);
}

export async function setOutageTask(db: Queryable, id: string, taskId: string): Promise<void> {
  await db.query(`update metering.outages set task_id = $2, updated_at = now() where id = $1`, [id, taskId]);
}
