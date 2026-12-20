// Приборы учёта (metering.meters). Пишет только приём от подключения; люди меняют только привязку.
import type { Queryable } from '../../../db/pool.ts';
import type { Outcome } from '../../integration/index.ts';

export interface MeterIn {
  externalId: string;
  label: string;
  resource: 'heat' | 'water' | 'other';
  modelCode?: string | null;
  serial?: string | null;
  addressText?: string | null;
  active: boolean;
}

/** Записать прибор. Новый — created, изменились поля — updated, иначе unchanged. */
export async function upsertMeter(
  db: Queryable, orgId: string, connector: string, m: MeterIn, readAt: string, mark: string | null,
): Promise<Outcome> {
  const { rows } = await db.query<{ created: boolean; changed: boolean }>(
    `with old as (select label, resource, model_code, serial, address_text, active from metering.meters
                  where connector = $2 and external_id = $3)
     insert into metering.meters (org_id, connector, external_id, label, resource, model_code, serial, address_text,
       active, read_at, full_mark)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     on conflict (org_id, connector, external_id) do update set label = excluded.label, resource = excluded.resource,
       model_code = excluded.model_code, serial = excluded.serial, address_text = excluded.address_text,
       active = excluded.active, read_at = greatest(meters.read_at, excluded.read_at),
       full_mark = coalesce(excluded.full_mark, meters.full_mark),
       updated_at = case when (meters.label, meters.resource, meters.model_code, meters.serial, meters.address_text,
         meters.active) is distinct from (excluded.label, excluded.resource, excluded.model_code, excluded.serial,
         excluded.address_text, excluded.active) then now() else meters.updated_at end
     where meters.read_at <= excluded.read_at
     returning (xmax = 0) as created,
       (select (o.label, o.resource, o.model_code, o.serial, o.address_text, o.active) is distinct from
         (meters.label, meters.resource, meters.model_code, meters.serial, meters.address_text, meters.active)
        from old o) as changed`,
    [orgId, connector, m.externalId, m.label, m.resource, m.modelCode ?? null, m.serial ?? null,
      m.addressText ?? null, m.active, readAt, mark],
  );
  const r = rows[0];
  if (!r) return 'unchanged';
  if (r.created) return 'created';
  return r.changed ? 'updated' : 'unchanged';
}

/** После полного списка: приборы, которых в нём не было, — неактивны. Связи с домами не трогаются. */
export async function deactivateMissing(db: Queryable, connector: string, mark: string): Promise<number> {
  const { rowCount } = await db.query(
    `update metering.meters set active = false, updated_at = now()
     where connector = $1 and active and full_mark is distinct from $2`,
    [connector, mark],
  );
  return rowCount ?? 0;
}

export async function meterIdsByExternal(db: Queryable, connector: string, ids: string[]): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; ext: string }>(
    `select id, external_id as ext from metering.meters where connector = $1 and external_id = any($2::text[])`,
    [connector, ids],
  );
  return new Map(rows.map((r) => [r.ext, r.id]));
}

/** Запомнить, какие сутки прибора подключение перечитало: окно расширяется, не сужается. */
export async function markChecked(db: Queryable, meterId: string, from: string, to: string): Promise<void> {
  await db.query(
    `update metering.meters set checked_from = least(coalesce(checked_from, $2::date), $2::date),
       checked_to = greatest(coalesce(checked_to, $3::date), $3::date)
     where id = $1`,
    [meterId, from, to],
  );
}

export interface MeterRow {
  id: string;
  connector: string;
  externalId: string;
  label: string;
  resource: string;
  modelCode: string | null;
  serial: string | null;
  addressText: string | null;
  active: boolean;
  checkedFrom: string | null;
  checkedTo: string | null;
}

export const METER_SELECT = `select m.id, m.connector, m.external_id as "externalId", m.label, m.resource,
  m.model_code as "modelCode", m.serial, m.address_text as "addressText", m.active,
  to_char(m.checked_from, 'YYYY-MM-DD') as "checkedFrom", to_char(m.checked_to, 'YYYY-MM-DD') as "checkedTo"
  from metering.meters m`;

export async function getMeter(db: Queryable, id: string): Promise<MeterRow | null> {
  const { rows } = await db.query<MeterRow>(`${METER_SELECT} where m.id = $1`, [id]);
  return rows[0] ?? null;
}

/** Приборы: все, одного дома (по действующей связи) или только с привязкой / без неё. */
export async function listMeterRows(db: Queryable, f: { houseId?: string; linked?: boolean }): Promise<MeterRow[]> {
  const { rows } = await db.query<MeterRow>(
    `${METER_SELECT}
     where ($1::uuid is null or exists (select 1 from metering.meter_links l where l.meter_id = m.id
              and l.house_id = $1 and l.valid_to is null))
       and ($2::boolean is null or $2 = exists (select 1 from metering.meter_links l where l.meter_id = m.id
              and l.valid_to is null))
     order by m.active desc, m.label limit 2000`,
    [f.houseId ?? null, f.linked ?? null],
  );
  return rows;
}

/** Последние сутки с записью по приборам. */
export async function lastDays(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; day: string }>(
    `select meter_id as id, to_char(max(day), 'YYYY-MM-DD') as day from metering.days
     where meter_id = any($1::uuid[]) group by meter_id`,
    [ids],
  );
  return new Map(rows.map((r) => [r.id, r.day]));
}
