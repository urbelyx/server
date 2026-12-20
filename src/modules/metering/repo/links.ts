// Привязка прибора к дому и вводу (metering.meter_links). История не удаляется: связь закрывается датой.
import type { Queryable } from '../../../db/pool.ts';

export type LinkInput = 'heating' | 'hot_water' | 'combined';

export interface LinkRow {
  id: string;
  meterId: string;
  houseId: string;
  input: LinkInput;
  from: string;
  to: string | null;
  confirmedBy: string | null;
}

const SELECT = `select id, meter_id as "meterId", house_id as "houseId", input,
  to_char(valid_from, 'YYYY-MM-DD') as "from", to_char(valid_to, 'YYYY-MM-DD') as "to", confirmed_by as "confirmedBy"
  from metering.meter_links`;

/** Действующая связь прибора — под блокировкой, чтобы две привязки не прошли одновременно. */
export async function openLinkForUpdate(db: Queryable, meterId: string): Promise<LinkRow | null> {
  const { rows } = await db.query<LinkRow>(`${SELECT} where meter_id = $1 and valid_to is null for update`, [meterId]);
  return rows[0] ?? null;
}

export async function linksOf(db: Queryable, meterIds: string[]): Promise<LinkRow[]> {
  const { rows } = await db.query<LinkRow>(
    `${SELECT} where meter_id = any($1::uuid[]) order by valid_from desc`,
    [meterIds],
  );
  return rows;
}

export async function closeLink(db: Queryable, id: string, to: string, reason: string | null): Promise<void> {
  await db.query(`update metering.meter_links set valid_to = $2, close_reason = $3 where id = $1`, [id, to, reason]);
}

export async function insertLink(
  db: Queryable,
  orgId: string,
  l: { meterId: string; houseId: string; input: LinkInput; from: string; confirmedBy: string },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into metering.meter_links (org_id, meter_id, house_id, input, valid_from, confirmed_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [orgId, l.meterId, l.houseId, l.input, l.from, l.confirmedBy],
  );
  return rows[0]!.id;
}
