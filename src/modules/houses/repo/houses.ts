// Чтение реестра домов Urbelyx (core.houses). Данные домов приходят из главной связи (registry.ts).
import type { Queryable } from '../../../db/pool.ts';
import { ownHouseSql } from './scope.ts';

export interface HouseRef {
  id: string;
  addressText: string;
  entrances: number | null;
  floors: number | null;
  active: boolean;
  serviceId: string | null;
}

const SELECT = `select id, address->>'text' as "addressText", entrances, floors, active, service_id as "serviceId"
  from core.houses`;

/** Поиск по началу слов адреса: каждое слово запроса должно встретиться в адресе. */
export async function searchHouses(db: Queryable, words: string[], limit: number): Promise<HouseRef[]> {
  const patterns = words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const { rows } = await db.query<HouseRef>(
    `${SELECT} where merged_into is null and address_norm like all ($1::text[]) order by active desc, address_norm limit $2`,
    [patterns, limit],
  );
  return rows;
}

/** Дома, все слова которых есть в адресе обращения, — самые подробные первыми. */
export async function housesWithin(db: Queryable, tokens: string[]): Promise<{ id: string; size: number }[]> {
  const { rows } = await db.query<{ id: string; size: number }>(
    `select id, cardinality(address_tokens) as size from core.houses
     where active and cardinality(address_tokens) > 0 and address_tokens <@ $1::text[]
     order by size desc limit 20`,
    [tokens],
  );
  return rows;
}

/**
 * То же с адресом и словами дома — для разбора текста жителя (где в тексте адрес).
 * own — образцы своих разделов (core.house_scope): житель видит только дома своей организации; null — все.
 */
export async function housesInsideText(
  db: Queryable,
  tokens: string[],
  own: string[] | null,
  limit = 5,
): Promise<{ id: string; addressText: string; settlement: string | null; tokens: string[] }[]> {
  const { rows } = await db.query<{ id: string; addressText: string; settlement: string | null; tokens: string[] }>(
    `select h.id, h.address->>'text' as "addressText", h.address->>'settlement' as settlement, h.address_tokens as tokens from core.houses h
     where h.active and cardinality(h.address_tokens) > 0 and h.address_tokens <@ $1::text[] and ${ownHouseSql(2)}
     order by cardinality(h.address_tokens) desc, h.address_norm limit $3`,
    [tokens, own, limit],
  );
  return rows;
}

export async function houseExists(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.houses where id = $1`, [id]);
  return (rowCount ?? 0) > 0;
}

/** Слова улиц из реестра, которые есть среди слов текста (без номеров домов). Для обезличивания перед помощником. */
export async function streetWordsAmong(db: Queryable, tokens: string[]): Promise<string[]> {
  const { rows } = await db.query<{ word: string }>(
    `select distinct t as word from core.houses h, unnest(h.address_tokens) t
     where h.address_tokens && $1::text[] and t = any($1::text[]) and t !~ '^[0-9]' and length(t) >= 4 limit 50`,
    [tokens],
  );
  return rows.map((r) => r.word);
}

/** Адрес и участок дома. */
export async function houseBrief(db: Queryable, id: string): Promise<{ addressText: string; serviceId: string | null } | null> {
  const { rows } = await db.query<{ addressText: string; serviceId: string | null }>(
    `select coalesce(address->>'text', '') as "addressText", service_id as "serviceId" from core.houses where id = $1`, [id]);
  return rows[0] ?? null;
}
