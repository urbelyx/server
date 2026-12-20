// Чтение реестра домов Urbelyx (core.houses). Данные домов приходят из главной связи (registry.ts).
import type { Queryable } from '../../../db/pool.ts';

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
    `${SELECT} where address_norm like all ($1::text[]) order by active desc, address_norm limit $2`,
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

/** То же с адресом и словами дома — для разбора текста жителя (где в тексте адрес). */
export async function housesInsideText(
  db: Queryable,
  tokens: string[],
): Promise<{ id: string; addressText: string; tokens: string[] }[]> {
  const { rows } = await db.query<{ id: string; addressText: string; tokens: string[] }>(
    `select id, address->>'text' as "addressText", address_tokens as tokens from core.houses
     where active and cardinality(address_tokens) > 0 and address_tokens <@ $1::text[]
     order by cardinality(address_tokens) desc, address_norm limit 5`,
    [tokens],
  );
  return rows;
}

/** Дома, в адресе которых есть все слова — для подсказки дома по названию прибора. */
export async function housesContaining(db: Queryable, tokens: string[]): Promise<{ id: string }[]> {
  const { rows } = await db.query<{ id: string }>(
    `select id from core.houses where active and address_tokens @> $1::text[] limit 2`,
    [tokens],
  );
  return rows;
}

/** Адреса домов по номерам. */
export async function houseAddresses(db: Queryable, ids: string[]): Promise<Map<string, string>> {
  const { rows } = await db.query<{ id: string; text: string }>(
    `select id, address->>'text' as text from core.houses where id = any($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((r) => [r.id, r.text]));
}

export async function houseExists(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.houses where id = $1`, [id]);
  return (rowCount ?? 0) > 0;
}
