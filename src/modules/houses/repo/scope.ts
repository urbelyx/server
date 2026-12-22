// Свои дома организации: разделы учётной системы (начало адреса объекта), чьи дома бот предлагает жителю.
import type { Queryable } from '../../../db/pool.ts';

/** Разделы своих домов; null — ограничения нет, свои все дома. */
export async function ownSections(db: Queryable): Promise<string[] | null> {
  const { rows } = await db.query<{ s: string[] }>(`select own_sections as s from core.house_scope`);
  return rows[0]?.s ?? null;
}

export async function setOwnSections(db: Queryable, orgId: string, sections: string[] | null): Promise<void> {
  if (!sections) {
    await db.query(`delete from core.house_scope where org_id = $1`, [orgId]);
    return;
  }
  await db.query(
    `insert into core.house_scope (org_id, own_sections) values ($1, $2)
     on conflict (org_id) do update set own_sections = excluded.own_sections, updated_at = now()`,
    [orgId, sections],
  );
}

/** Условие «у дома есть объект из своего раздела» для запроса по core.houses h; $n — массив образцов или null. */
export function ownHouseSql(param: number): string {
  return `($${param}::text[] is null or exists (
    select 1 from core.house_links ol
    join integration.houses oi on oi.org_id = ol.org_id and oi.connector = ol.connector and oi.external_id = ol.external_id
    where ol.house_id = h.id and regexp_replace(lower(btrim(split_part(oi.address->>'text', ',', 1))), '\\s+', ' ', 'g') ~ any ($${param}::text[])))`;
}
