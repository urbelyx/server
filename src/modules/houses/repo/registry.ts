// Реестр домов: дома Urbelyx и связи с внешними системами (core.houses, core.house_links).
import type { Queryable } from '../../../db/pool.ts';

const DATA = ['address', 'address_norm', 'address_tokens', 'fias_id', 'floors', 'entrances', 'built_year', 'active'];
const LINKED = `not exists (select 1 from core.house_links l
  where l.org_id = i.org_id and l.connector = i.connector and l.external_id = i.external_id)`;

/**
 * Новые дома копии внешней системы: дом Urbelyx с тем же номером, что запись копии, и главная связь.
 * Уже связанный внешний номер новый дом не создаёт — повторное чтение дублей не даёт.
 */
export async function addUnlinked(db: Queryable, orgId: string, connector: string): Promise<number> {
  const { rowCount } = await db.query(
    `insert into core.houses (id, org_id, ${DATA.join(', ')})
     select i.id, i.org_id, ${DATA.map((c) => `i.${c}`).join(', ')} from integration.houses i
     where i.org_id = $1 and i.connector = $2 and ${LINKED}
     on conflict (id) do nothing`,
    [orgId, connector],
  );
  await db.query(
    `insert into core.house_links (org_id, connector, external_id, house_id, is_primary)
     select i.org_id, i.connector, i.external_id, i.id,
            not exists (select 1 from core.house_links p where p.house_id = i.id and p.is_primary)
     from integration.houses i
     where i.org_id = $1 and i.connector = $2 and ${LINKED}
       and exists (select 1 from core.houses h where h.id = i.id and h.org_id = i.org_id)
     on conflict do nothing`,
    [orgId, connector],
  );
  return rowCount ?? 0;
}

const FIELDS = DATA.filter((c) => c !== 'active');

/**
 * Данные домов, у которых главная связь — это подключение, берутся из его копии.
 * Активен дом, если активен хоть один связанный объект: у склеенного дома объектов несколько (миграция 0033).
 */
export async function refreshFromPrimary(db: Queryable, orgId: string, connector: string): Promise<number> {
  const { rowCount } = await db.query(
    `update core.houses h set ${FIELDS.map((c) => `${c} = i.${c}`).join(', ')}, updated_at = now()
     from core.house_links l
     join integration.houses i on i.org_id = l.org_id and i.connector = l.connector and i.external_id = l.external_id
     where l.house_id = h.id and l.is_primary and l.org_id = $1 and l.connector = $2
       and row(${FIELDS.map((c) => `h.${c}`).join(', ')})::text is distinct from row(${FIELDS.map((c) => `i.${c}`).join(', ')})::text`,
    [orgId, connector],
  );
  const active = await db.query(
    `update core.houses h set active = x.active, updated_at = now()
     from (select l.house_id, bool_or(i.active) as active from core.house_links l
           join integration.houses i on i.org_id = l.org_id and i.connector = l.connector and i.external_id = l.external_id
           where l.org_id = $1 group by l.house_id) x
     where h.id = x.house_id and h.merged_into is null and h.active is distinct from x.active`,
    [orgId],
  );
  return (rowCount ?? 0) + (active.rowCount ?? 0);
}

/** Дом Urbelyx по внешнему номеру. */
export async function houseByExternal(db: Queryable, connector: string, externalId: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `select house_id as id from core.house_links where connector = $1 and external_id = $2`,
    [connector, externalId],
  );
  return rows[0]?.id ?? null;
}
