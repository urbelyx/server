// Хранение отключений: core.outages и core.outage_places. Склеенный дом читается как главный.
import type { Queryable } from '../../../db/pool.ts';
import type { Part, Unit } from '../service/places.ts';

export type Resource = 'cold_water' | 'hot_water' | 'heating' | 'electricity' | 'gas';
export type OutageState = 'draft' | 'confirmed' | 'finished' | 'cancelled';
export type SourceKind = 'dispatcher' | 'accounting' | 'resident' | 'supplier' | 'production' | 'metering' | 'other';

export interface PlaceRow {
  id: string;
  houseId: string;
  addressText: string;
  /** Участок дома — для зоны ответственности. */
  houseServiceId: string | null;
  part: Part;
  name: string | null;
  confirmedAt: Date | null;
  restoredAt: Date | null;
}

export interface OutageRow {
  id: string;
  version: number;
  resource: Resource;
  kind: 'planned' | 'emergency';
  state: OutageState;
  reason: string;
  sourceKind: SourceKind;
  sourceNote: string | null;
  serviceId: string;
  serviceName: string;
  plannedStartAt: Date | null;
  actualStartAt: Date | null;
  plannedEndAt: Date | null;
  actualEndAt: Date | null;
  noticeId: string | null;
  registeredBy: string;
  registeredName: string | null;
  registeredAt: Date;
  registeredRaw: string;
  confirmedBy: string | null;
  confirmedName: string | null;
  confirmedAt: Date | null;
  finishedBy: string | null;
  finishedName: string | null;
  finishedAt: Date | null;
  cancelReason: string | null;
  checkSince: Date | null;
}

export interface OutageFull extends OutageRow {
  places: PlaceRow[];
}

const NAME = (col: string) => `(select p.name from core.people p where p.id = o.${col})`;
export const SELECT = `select o.id, o.version, o.resource, o.kind, o.state, o.reason, o.source_kind as "sourceKind",
  o.source_note as "sourceNote", o.service_id as "serviceId",
  (select s.title from core.services s where s.id = o.service_id) as "serviceName",
  o.planned_start_at as "plannedStartAt", o.actual_start_at as "actualStartAt", o.planned_end_at as "plannedEndAt",
  o.actual_end_at as "actualEndAt", o.notice_id as "noticeId",
  o.registered_by as "registeredBy", ${NAME('registered_by')} as "registeredName", o.registered_at as "registeredAt",
  to_char(o.registered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "registeredRaw",
  o.confirmed_by as "confirmedBy", ${NAME('confirmed_by')} as "confirmedName", o.confirmed_at as "confirmedAt",
  o.finished_by as "finishedBy", ${NAME('finished_by')} as "finishedName", o.finished_at as "finishedAt",
  o.cancel_reason as "cancelReason", o.check_since as "checkSince"
  from core.outages o`;

/** Добавить к записям их места одним запросом. */
export async function withPlaces(db: Queryable, rows: OutageRow[]): Promise<OutageFull[]> {
  if (!rows.length) return [];
  const { rows: places } = await db.query<PlaceRow & { outageId: string }>(
    `select p.id, p.outage_id as "outageId", coalesce(m.id, h.id) as "houseId", p.part, p.name,
       coalesce(m.address->>'text', h.address->>'text', '') as "addressText",
       coalesce(m.service_id, h.service_id) as "houseServiceId", p.confirmed_at as "confirmedAt", p.restored_at as "restoredAt"
     from core.outage_places p join core.houses h on h.id = p.house_id left join core.houses m on m.id = h.merged_into
     where p.outage_id = any($1::uuid[]) order by h.address_norm, p.part <> 'house', p.part, length(p.name), p.name, p.id`,
    [rows.map((r) => r.id)],
  );
  const by = new Map(rows.map((r) => [r.id, { ...r, places: [] as PlaceRow[] }]));
  for (const { outageId, ...p } of places) by.get(outageId)!.places.push(p);
  return [...by.values()];
}

/** lock — запись меняется одним человеком. Ссылку на неё из задачи (внешний ключ) такая блокировка не держит: иначе правка адреса ждала бы подтверждения, а оно — её. */
export async function getOutage(db: Queryable, id: string, lock = false): Promise<OutageFull | null> {
  const { rows } = await db.query<OutageRow>(`${SELECT} where o.id = $1 ${lock ? 'for no key update of o' : ''}`, [id]);
  return (await withPlaces(db, rows))[0] ?? null;
}

/** Незавершённые записи о ресурсе, которые касаются этих домов (и домов, склеенных с ними). */
export async function openAt(db: Queryable, resource: Resource, houseIds: string[]): Promise<OutageFull[]> {
  const { rows } = await db.query<OutageRow>(
    `${SELECT} where o.resource = $1 and o.state in ('draft', 'confirmed') and exists (
       select 1 from core.outage_places p join core.houses h on h.id = p.house_id
       where p.outage_id = o.id and coalesce(h.merged_into, h.id) = any($2::uuid[]))
     order by o.registered_at`,
    [resource, houseIds],
  );
  return withPlaces(db, rows);
}

/**
 * Подтверждённые отключения дома, начавшиеся к моменту at, — под разделяемой блокировкой: отметить восстановление
 * одновременно с сохранением обращения нельзя, одно дождётся другого. lock = false — когда задача уже заблокирована:
 * подтверждение связи берёт сначала отключение, потом задачу, и дом перед закрытием сверяет ещё раз.
 */
export async function lockConfirmed(db: Queryable, resource: Resource, houseId: string, at: string, lock = true): Promise<OutageFull[]> {
  const { rows } = await db.query<OutageRow>(
    `${SELECT} where o.resource = $1 and o.state in ('confirmed', 'finished')
       and coalesce(o.actual_start_at, o.planned_start_at) <= $3 and (o.actual_end_at is null or o.actual_end_at > $3)
       and exists (select 1 from core.outage_places p join core.houses h on h.id = p.house_id
         where p.outage_id = o.id and coalesce(h.merged_into, h.id) = $2)
     order by o.registered_at ${lock ? 'for share of o' : ''}`,
    [resource, houseId, at],
  );
  return withPlaces(db, rows);
}

/** Записи об одном ресурсе регистрируются по очереди: два одновременных одинаковых отключения не появятся. */
export async function lockResource(db: Queryable, orgId: string, resource: Resource): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended('outage:' || $1 || ':' || $2, 0))`, [orgId, resource]);
}

export interface OutageFields {
  resource: Resource;
  kind: 'planned' | 'emergency';
  reason: string;
  sourceKind: SourceKind;
  sourceNote: string | null;
  serviceId: string;
  plannedStartAt: string | Date | null;
  actualStartAt: string | Date | null;
  plannedEndAt: string | Date | null;
}

const values = (f: OutageFields) =>
  [f.resource, f.kind, f.reason, f.sourceKind, f.sourceNote, f.serviceId, f.plannedStartAt, f.actualStartAt, f.plannedEndAt];

export async function insertOutage(db: Queryable, orgId: string, by: string, f: OutageFields, noticeId: string | null): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into core.outages (resource, kind, reason, source_kind, source_note, service_id, planned_start_at, actual_start_at,
       planned_end_at, org_id, registered_by, notice_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) returning id`,
    [...values(f), orgId, by, noticeId],
  );
  return rows[0]!.id;
}

/** Поля записи. Новый срок снимает отметку «уточнить»: ждём заново. */
export async function updateFields(db: Queryable, id: string, f: OutageFields): Promise<void> {
  await db.query(
    `update core.outages set resource = $1, kind = $2, reason = $3, source_kind = $4, source_note = $5, service_id = $6,
       planned_start_at = $7, actual_start_at = $8, planned_end_at = $9,
       check_since = case when planned_end_at is distinct from $9 then null else check_since end, version = version + 1, updated_at = now()
     where id = $10`,
    [...values(f), id],
  );
}

export async function insertPlaces(db: Queryable, orgId: string, id: string, units: Unit[]): Promise<void> {
  await db.query(
    `insert into core.outage_places (org_id, outage_id, house_id, part, name)
     select $1, $2, x.* from unnest($3::uuid[], $4::text[], $5::text[]) as x(house_id, part, name) on conflict do nothing`,
    [orgId, id, units.map((u) => u.houseId), units.map((u) => u.part), units.map((u) => u.name)],
  );
}

/** Заменить места ещё не подтверждённой записи. */
export async function clearDraftPlaces(db: Queryable, id: string): Promise<void> {
  await db.query(`delete from core.outage_places where outage_id = $1 and confirmed_at is null`, [id]);
}

export async function touch(db: Queryable, id: string): Promise<void> {
  await db.query(`update core.outages set version = version + 1, updated_at = now() where id = $1`, [id]);
}

export async function confirmAll(db: Queryable, id: string, by: string): Promise<void> {
  await db.query(`update core.outage_places set confirmed_at = now() where outage_id = $1 and confirmed_at is null`, [id]);
  await db.query(
    `update core.outages set state = 'confirmed', confirmed_by = coalesce(confirmed_by, $2), confirmed_at = coalesce(confirmed_at, now()),
       version = version + 1, updated_at = now() where id = $1`, [id, by]);
}

export async function restorePlaces(db: Queryable, placeIds: string[], by: string, at: string): Promise<void> {
  await db.query(
    `update core.outage_places set restored_at = $3, restored_by = $2 where id = any($1::uuid[]) and restored_at is null`, [placeIds, by, at]);
}

/** Исключение внутри целиком отключённого дома: здесь ресурс уже есть. */
export async function insertRestored(db: Queryable, orgId: string, id: string, units: Unit[], by: string, at: string): Promise<void> {
  await db.query(
    `insert into core.outage_places (org_id, outage_id, house_id, part, name, confirmed_at, restored_at, restored_by)
     select $1, $2, x.*, now(), $7, $6 from unnest($3::uuid[], $4::text[], $5::text[]) as x(house_id, part, name) on conflict do nothing`,
    [orgId, id, units.map((u) => u.houseId), units.map((u) => u.part), units.map((u) => u.name), by, at],
  );
}

export async function finish(db: Queryable, id: string, by: string, at: string): Promise<void> {
  await db.query(
    `update core.outages set state = 'finished', actual_end_at = $3, finished_by = $2, finished_at = now(), check_since = null,
       version = version + 1, updated_at = now() where id = $1`, [id, by, at]);
}

export async function cancel(db: Queryable, id: string, by: string, reason: string): Promise<void> {
  await db.query(
    `update core.outages set state = 'cancelled', cancel_reason = $3, finished_by = $2, finished_at = now(), check_since = null,
       version = version + 1, updated_at = now() where id = $1`, [id, by, reason]);
}

export interface HouseInfo {
  houseId: string;
  houseServiceId: string | null;
}

/** Дома по номерам: склеенный — как главный. Чужих и неизвестных в ответе нет. */
export async function housesInfo(db: Queryable, ids: string[]): Promise<Map<string, HouseInfo>> {
  const { rows } = await db.query<HouseInfo & { asked: string }>(
    `select h.id as asked, coalesce(m.id, h.id) as "houseId", coalesce(m.service_id, h.service_id) as "houseServiceId"
     from core.houses h left join core.houses m on m.id = h.merged_into where h.id = any($1::uuid[])`, [ids]);
  return new Map(rows.map((r) => [r.asked, { houseId: r.houseId, houseServiceId: r.houseServiceId }]));
}

export async function noticeUsed(db: Queryable, noticeId: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from core.outages where notice_id = $1 and state <> 'cancelled'`, [noticeId]);
  return (rowCount ?? 0) > 0;
}
