// Список отключений с отборами и числами вкладок, история, отметка «срок прошёл».
import type { Queryable } from '../../../db/pool.ts';
import { badRequest } from '../../../http/errors.ts';
import { SELECT, withPlaces, type OutageFull, type OutageRow, type Resource } from './outages.ts';

export type View = 'active' | 'pending' | 'planned' | 'finished';

export interface OutageQuery {
  view?: View;
  resource?: Resource;
  houseId?: string;
  limit: number;
  cursor?: string;
}

const STARTED = 'coalesce(o.actual_start_at, o.planned_start_at) <= now()';
const PENDING = `(o.state = 'draft' or (o.state = 'confirmed' and exists (
  select 1 from core.outage_places q where q.outage_id = o.id and q.confirmed_at is null)))`;
const VIEW: Record<View, string> = {
  active: `o.state = 'confirmed' and ${STARTED}`,
  pending: PENDING,
  planned: `o.state = 'confirmed' and not (${STARTED})`,
  finished: `o.state in ('finished', 'cancelled')`,
};
const OVERDUE = `o.state = 'confirmed' and o.planned_end_at < now()`;

/** Видно всё (null) или отключения этих служб и домов их участков. */
function scopeSql(services: string[] | null, n: number): string {
  if (!services) return `$${n}::uuid[] is null`;
  return `(o.service_id = any($${n}::uuid[]) or exists (select 1 from core.outage_places p join core.houses h on h.id = p.house_id
    left join core.houses m on m.id = h.merged_into where p.outage_id = o.id and coalesce(m.service_id, h.service_id) = any($${n}::uuid[])))`;
}

function decode(raw: string): [string, string] {
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(c) && c.length === 2 && c.every((x) => typeof x === 'string')) return c as [string, string];
  } catch {
    // ниже — общий отказ
  }
  throw badRequest('Неверная метка продолжения списка');
}

export async function listOutages(db: Queryable, services: string[] | null, q: OutageQuery) {
  const args: unknown[] = [services];
  const add = (v: unknown) => `$${args.push(v)}`;
  const w = [scopeSql(services, 1)];
  if (q.view) w.push(VIEW[q.view]);
  if (q.resource) w.push(`o.resource = ${add(q.resource)}`);
  if (q.houseId) {
    w.push(`exists (select 1 from core.outage_places p join core.houses h on h.id = p.house_id
      where p.outage_id = o.id and ${add(q.houseId)} in (h.id, h.merged_into))`);
  }
  if (q.cursor) {
    const [at, id] = decode(q.cursor);
    w.push(`(o.registered_at, o.id) < (${add(at)}::timestamptz, ${add(id)}::uuid)`);
  }
  const { rows } = await db.query<OutageRow>(
    `${SELECT} where ${w.join(' and ')} order by o.registered_at desc, o.id desc limit ${add(q.limit + 1)}`, args);
  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  const nextCursor = rows.length > q.limit && last ? Buffer.from(JSON.stringify([last.registeredRaw, last.id])).toString('base64url') : null;
  return { items: await withPlaces(db, page), nextCursor };
}

/** Незаконченные отключения, где у этих домов ещё есть невосстановленное место. */
export async function openOutagesAt(db: Queryable, services: string[] | null, houseIds: string[]): Promise<OutageFull[]> {
  const { rows } = await db.query<OutageRow>(
    `${SELECT} where o.state in ('draft', 'confirmed') and ${scopeSql(services, 1)}
       and exists (select 1 from core.outage_places q where q.outage_id = o.id and q.restored_at is null and q.house_id = any($2::uuid[]))
     order by coalesce(o.actual_start_at, o.planned_start_at, o.registered_at), o.id limit 20`, [services, houseIds]);
  return withPlaces(db, rows);
}

export async function countOutages(db: Queryable, services: string[] | null) {
  const { rows } = await db.query<{ active: number; pending: number; planned: number; overdue: number }>(
    `select count(*) filter (where ${VIEW.active})::int as active, count(*) filter (where ${VIEW.pending})::int as pending,
       count(*) filter (where ${VIEW.planned})::int as planned, count(*) filter (where ${OVERDUE})::int as overdue
     from core.outages o where o.state in ('draft', 'confirmed') and ${scopeSql(services, 1)}`, [services]);
  return rows[0]!;
}

/** Службы, за которыми закреплены дома (участки). */
export async function servicesWithHouses(db: Queryable): Promise<Set<string>> {
  const { rows } = await db.query<{ id: string }>(`select distinct service_id as id from core.houses where service_id is not null and merged_into is null`);
  return new Set(rows.map((r) => r.id));
}

export interface Change {
  field: string;
  from: string | null;
  to: string | null;
}

export interface HistoryRow {
  at: Date;
  action: string;
  actorId: string | null;
  actorName: string | null;
  note: string | null;
  places: string[];
  changes: Change[];
}

export async function addHistory(
  db: Queryable, orgId: string, id: string, actorId: string | null, action: string,
  d: { note?: string | null; places?: string[]; changes?: Change[] } = {},
): Promise<void> {
  await db.query(
    `insert into core.outage_history (org_id, outage_id, actor_id, action, note, places, changes) values ($1, $2, $3, $4, $5, $6, $7)`,
    [orgId, id, actorId, action, d.note?.trim() || null, JSON.stringify(d.places ?? []), JSON.stringify(d.changes ?? [])]);
}

export async function historyOf(db: Queryable, id: string): Promise<HistoryRow[]> {
  const { rows } = await db.query<HistoryRow>(
    `select h.at, h.action, h.actor_id as "actorId", (select p.name from core.people p where p.id = h.actor_id) as "actorName",
       h.note, h.places, h.changes from core.outage_history h where h.outage_id = $1 order by h.id`, [id]);
  return rows;
}

/** Действующие, где срок прошёл или его не знают дольше $1 часов; ещё не отмеченные. Занятые другим действием — в следующий раз. */
export async function markOverdue(db: Queryable, unknownHours: number): Promise<OutageFull[]> {
  const { rows } = await db.query<{ id: string }>(
    `update core.outages set check_since = now() where id in (
       select o.id from core.outages o where o.state = 'confirmed' and o.check_since is null and (o.planned_end_at < now()
         or (o.planned_end_at is null and greatest(coalesce(o.actual_start_at, o.planned_start_at), o.confirmed_at) < now() - make_interval(hours => $1)))
       limit 100 for update skip locked) returning id`, [unknownHours]);
  if (!rows.length) return [];
  const { rows: full } = await db.query<OutageRow>(`${SELECT} where o.id = any($1::uuid[])`, [rows.map((r) => r.id)]);
  return withPlaces(db, full);
}
