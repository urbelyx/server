// Копия справочников внешней системы: ЖЭУ, дома, лицевые счета. Ключ — подключение + ключ записи.
import type { Queryable } from '../../../db/pool.ts';

export type RefTable = 'units' | 'houses' | 'accounts';

/** Поля справочника в порядке значений, которые передаёт служба. */
export const REF_COLUMNS: Record<RefTable, string[]> = {
  units: ['name', 'active'],
  houses: ['unit_external_id', 'address', 'fias_id', 'floors', 'entrances', 'built_year', 'active', 'address_norm', 'address_tokens'],
  accounts: ['number', 'house_external_id', 'premise', 'entrance', 'floor', 'opened_on', 'closed_on', 'active'],
};

export interface RefKey {
  orgId: string;
  connector: string;
  externalId: string;
}

/**
 * Вставить или обновить запись. Пачка, прочитанная раньше уже принятой, запись не трогает.
 * Возвращает, что произошло: новая запись, изменились данные или нет.
 */
export async function upsertRef(
  db: Queryable,
  table: RefTable,
  key: RefKey,
  values: unknown[],
  meta: { readAt: string; fullMark: string | null },
): Promise<'created' | 'updated' | 'unchanged'> {
  const cols = REF_COLUMNS[table];
  const t = `integration.${table}`;
  const params = cols.map((_, i) => `$${i + 4}`);
  const n = cols.length + 4;
  const row = (prefix: string) => `row(${cols.map((c) => `${prefix}${c}`).join(', ')})::text`;
  const { rows } = await db.query<{ created: boolean; changed: boolean }>(
    `with old as (select ${row('')} as d from ${t} where org_id = $1 and connector = $2 and external_id = $3)
     insert into ${t} as cur (org_id, connector, external_id, ${cols.join(', ')}, read_at, full_mark)
     values ($1, $2, $3, ${params.join(', ')}, $${n}, $${n + 1})
     on conflict (org_id, connector, external_id) do update set
       ${cols.map((c) => `${c} = excluded.${c}`).join(', ')},
       read_at = excluded.read_at,
       full_mark = coalesce(excluded.full_mark, cur.full_mark),
       updated_at = case when ${row('cur.')} is distinct from ${row('excluded.')} then now() else cur.updated_at end
     where excluded.read_at >= cur.read_at
     returning (xmax = 0) as created, (select d from old) is distinct from ${row('')} as changed`,
    [key.orgId, key.connector, key.externalId, ...values, meta.readAt, meta.fullMark],
  );
  const r = rows[0];
  if (!r) return 'unchanged';
  return r.created ? 'created' : r.changed ? 'updated' : 'unchanged';
}

/** После полного списка: записи, которых в нём не было, помечаются неактивными (не удаляются). */
export async function deactivateMissing(
  db: Queryable,
  table: RefTable,
  m: { orgId: string; connector: string; mark: string; readAt: string },
): Promise<number> {
  const { rowCount } = await db.query(
    `update integration.${table} set active = false, updated_at = now()
     where org_id = $1 and connector = $2 and active and full_mark is distinct from $3 and read_at <= $4`,
    [m.orgId, m.connector, m.mark, m.readAt],
  );
  return rowCount ?? 0;
}

/** Номер дома в нашей копии по ключу внешней системы — для адреса задачи. */
export async function houseIdOf(db: Queryable, connector: string, externalId: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select id from integration.houses where connector = $1 and external_id = $2`,
    [connector, externalId],
  );
  return rows[0]?.id ?? null;
}
