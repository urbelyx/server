// Разбор одного (склеенного) сообщения жителя на части черновика: дом, квартира, телефон, описание.
import { flatIn, otherCity, splitHouseFlat, stripParts } from './address.ts';
import { phoneIn } from './intent.ts';
import type { FoundHouse, HouseRef, Ports } from './types.ts';

export interface Parsed {
  houses: HouseRef[];
  flat: string | null;
  phone: string | null;
  otherCity: string | null;
  /** Текст без адреса, квартиры, телефона и приветствия. */
  rest: string;
}

async function findHouses(ports: Ports, raw: string): Promise<{ found: FoundHouse[]; flat: string | null; part: string | null }> {
  const found = await ports.housesIn(raw);
  if (found.length > 0) return { found, flat: null, part: null };
  const split = splitHouseFlat(raw);
  if (!split) return { found, flat: null, part: null };
  const retry = await ports.housesIn(split.text);
  return retry.length > 0 ? { found: retry, flat: split.flat, part: raw.match(/\d{1,4}[а-яА-Я]?\s*[-/]\s*\d{1,4}/u)?.[0] ?? null } : { found, flat: null, part: null };
}

export async function parse(ports: Ports, raw: string): Promise<Parsed> {
  const phone = phoneIn(raw);
  const text = phone ? raw.replace(phone.match, ' ') : raw;
  const flat = flatIn(text);
  const { found, flat: dashFlat, part } = await findHouses(ports, flat ? text.replace(flat.match, ' ') : text);
  const city = otherCity(text, found[0]?.text ?? null);
  const houses = city ? [] : found.map((h) => ({ houseId: h.houseId, text: h.text, ...(h.partner ? { partner: h.partner } : {}) }));
  const parts = [phone?.match, flat?.match, part].filter((p): p is string => Boolean(p));
  const tokens = city ? [] : (found[0]?.tokens ?? []);
  return {
    houses, flat: flat?.flat ?? dashFlat, phone: phone?.phone ?? null, otherCity: city,
    rest: stripParts(raw, parts, tokens, city ? null : (found[0]?.text ?? null)),
  };
}
