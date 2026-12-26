import type { PoolClient } from 'pg';
import { notFound } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { titlesOf } from '../../services/index.ts';
import { countOutages, historyOf, listOutages, type OutageQuery } from '../repo/list.ts';
import { getOutage } from '../repo/outages.ts';
import { viewScope, visible } from './access.ts';
import type { Part } from './places.ts';
import { viewsOf } from './view.ts';

export async function list(db: PoolClient, me: Principal, q: OutageQuery) {
  const services = viewScope(me);
  const page = await listOutages(db, services, q);
  return { items: await viewsOf(db, me, page.items), nextCursor: page.nextCursor, counts: await countOutages(db, services) };
}

async function visibleOutage(db: PoolClient, me: Principal, id: string) {
  const o = await getOutage(db, id);
  if (!o || !visible(viewScope(me), o)) throw notFound();
  return o;
}

export const get = async (db: PoolClient, me: Principal, id: string) => (await viewsOf(db, me, [await visibleOutage(db, me, id)]))[0]!;

export function placeText(address: string, part: Part, name: string | null): string {
  return part === 'house' ? address : `${address}, ${part === 'entrance' ? 'подъезд' : 'стояк'} ${name}`;
}

export async function history(db: PoolClient, me: Principal, id: string) {
  await visibleOutage(db, me, id);
  const rows = await historyOf(db, id);
  const refs = rows.map((r) => r.places.map((p) => JSON.parse(p) as [string, Part, string | null]));
  const ids = [...new Set(refs.flat().map((r) => r[0]))];
  const { rows: houses } = await db.query<{ id: string; text: string }>(
    `select id, coalesce(address->>'text', '') as text from core.houses where id = any($1::uuid[])`, [ids]);
  const address = new Map(houses.map((h) => [h.id, h.text]));
  const services = await titlesOf(db, rows.flatMap((r) => r.changes.filter((c) => c.field === 'serviceId').flatMap((c) => [c.from!, c.to!])));
  const value = (field: string, v: string | null) => (field === 'serviceId' && v ? (services.get(v) ?? v) : v);
  return {
    items: rows.map((r, i) => ({
      ...r, places: refs[i]!.map(([h, part, name]) => placeText(address.get(h) ?? '', part, name)),
      changes: r.changes.map((c) => ({ ...c, from: value(c.field, c.from), to: value(c.field, c.to) })),
    })),
  };
}
