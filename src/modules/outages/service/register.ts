// Регистрация, исправление до подтверждения и дополнение отключения.
import type { PoolClient } from 'pg';
import { badRequest, conflict, notFound } from '../../../http/errors.ts';
import { record, type JournalStep } from '../../journal/index.ts';
import { noticeExists } from '../../notices/index.ts';
import { servicesWith, scopeOf, type Principal } from '../../rights/index.ts';
import { getDefaultService, getService } from '../../services/index.ts';
import { addHistory, type Change } from '../repo/list.ts';
import * as repo from '../repo/outages.ts';
import { ensureRight, visible, viewScope } from './access.ts';
import { ensureUnique } from './duplicates.ts';
import { startOf, sameUnit, unitsOf, type PlaceInput, type Unit } from './places.ts';

export interface OutageInput {
  resource: repo.Resource;
  kind: 'planned' | 'emergency';
  reason: string;
  source: { kind: repo.SourceKind; note?: string | null };
  serviceId?: string;
  plannedStartAt?: string | null;
  actualStartAt?: string | null;
  plannedEndAt?: string | null;
  places: PlaceInput[];
  noticeId?: string;
}

/** Запас на медленную связь: «сейчас» с телефона не считается будущим. */
const EARLY = 5 * 60_000;
const text = (v: string, what: string): string => {
  const t = v.trim();
  if (!t) throw badRequest(`Укажите ${what}`);
  return t;
};

export type Fields = repo.OutageFields;
export type Placed = Unit & { houseServiceId: string | null };

export function checkPeriod(f: Fields): void {
  if (f.kind === 'planned' && !f.plannedStartAt) throw badRequest('Для планового отключения укажите, когда оно начнётся');
  if (f.kind === 'emergency' && !f.actualStartAt) throw badRequest('Для аварийного отключения укажите, когда оно началось');
  if (f.actualStartAt && new Date(f.actualStartAt).getTime() > Date.now() + EARLY) throw badRequest('Фактическое начало не может быть в будущем');
  if (f.plannedEndAt && new Date(f.plannedEndAt) <= startOf(f)) throw badRequest('Срок восстановления должен быть позже начала');
}

/** Места с главными домами и их участками; чужой или неизвестный дом — отказ. */
export async function placed(db: PoolClient, input: PlaceInput[]): Promise<Placed[]> {
  const info = await repo.housesInfo(db, [...new Set(input.map((p) => p.houseId))]);
  if (input.some((p) => !info.has(p.houseId))) throw badRequest('Дом не найден');
  const units = unitsOf(input.map((p) => ({ ...p, houseId: info.get(p.houseId)!.houseId })));
  const service = new Map([...info.values()].map((h) => [h.houseId, h.houseServiceId]));
  return units.map((u) => ({ ...u, houseServiceId: service.get(u.houseId) ?? null }));
}

/** Ответственная служба: указанная → единственная служба полномочия → участок домов, если он один → по умолчанию. */
async function serviceFor(db: PoolClient, me: Principal, given: string | undefined, places: Placed[]): Promise<string> {
  const own = scopeOf(me, 'outages.register') === 'org' ? [] : servicesWith(me, 'outages.register');
  const areas = [...new Set(places.map((p) => p.houseServiceId))];
  const id = given ?? (own.length === 1 ? own[0]! : areas.length === 1 ? areas[0] : null);
  const service = id ? await getService(db, id) : await getDefaultService(db);
  if (!service) throw badRequest(id ? 'Служба не найдена' : 'Укажите ответственную службу');
  return service.id;
}

export const journal = (db: PoolClient, me: Principal, id: string, action: JournalStep<'outages.'>, details: Record<string, unknown> = {}) =>
  record(db, { orgId: me.orgId, actorId: me.userId, action: `outages.${action}`, objectType: 'outage', objectId: id, details });

/** Место для истории: дом — номером, адрес подставится при чтении. */
export const placeRef = (u: Unit) => JSON.stringify([u.houseId, u.part, u.name]);

export async function register(db: PoolClient, me: Principal, input: OutageInput): Promise<repo.OutageFull> {
  const places = await placed(db, input.places);
  const now = new Date().toISOString();
  const fields: Fields = {
    resource: input.resource, kind: input.kind, reason: text(input.reason, 'причину'),
    sourceKind: input.source.kind, sourceNote: input.source.note?.trim() || null,
    serviceId: await serviceFor(db, me, input.serviceId, places),
    plannedStartAt: input.plannedStartAt ?? null, plannedEndAt: input.plannedEndAt ?? null,
    actualStartAt: input.actualStartAt ?? (input.kind === 'emergency' ? now : null),
  };
  checkPeriod(fields);
  await ensureRight(db, me, 'outages.register', { serviceId: fields.serviceId, places });
  await repo.lockResource(db, me.orgId, fields.resource);
  if (input.noticeId) {
    if (!(await noticeExists(db, input.noticeId))) throw badRequest('Черновик не найден');
    if (await repo.noticeUsed(db, input.noticeId)) throw conflict('По этому черновику отключение уже зарегистрировано', 'notice_used');
  }
  await ensureUnique(db, fields.resource, places, fields);
  const id = await repo.insertOutage(db, me.orgId, me.userId, fields, input.noticeId ?? null);
  await repo.insertPlaces(db, me.orgId, id, places);
  await addHistory(db, me.orgId, id, me.userId, 'registered', { places: places.map(placeRef) });
  await journal(db, me, id, 'registered', { resource: fields.resource, kind: fields.kind, serviceId: fields.serviceId, noticeId: input.noticeId ?? null });
  return (await repo.getOutage(db, id))!;
}

/** Найти под блокировкой: не видно — «не найдено», версия не та — отказ. */
export async function lockOutage(db: PoolClient, me: Principal, id: string, expected?: number): Promise<repo.OutageFull> {
  const o = await repo.getOutage(db, id, true);
  if (!o || !visible(viewScope(me), o)) throw notFound();
  if (expected !== undefined && expected !== o.version) {
    throw conflict('Запись уже изменили, пока вы её смотрели. Обновите карточку и повторите', 'stale_version');
  }
  return o;
}

export const badState = (o: repo.OutageFull) => {
  const ru = { draft: 'ждёт подтверждения', confirmed: 'уже подтверждена', finished: 'завершена', cancelled: 'отменена' };
  return conflict(`Запись ${ru[o.state]} — так с ней нельзя`, 'bad_state');
};

export const fieldsOf = (o: repo.OutageFull): Fields => ({
  resource: o.resource, kind: o.kind, reason: o.reason, sourceKind: o.sourceKind, sourceNote: o.sourceNote, serviceId: o.serviceId,
  plannedStartAt: o.plannedStartAt, actualStartAt: o.actualStartAt, plannedEndAt: o.plannedEndAt,
});

const show = (v: string | Date | null) => (v instanceof Date ? v.toISOString() : v);
const DATES = new Set(['plannedStartAt', 'actualStartAt', 'plannedEndAt']);

/** Что изменилось — прежнее и новое значение для истории. */
export function changesOf(a: Fields, b: Fields): Change[] {
  const norm = (k: string, v: string | Date | null) => (v && DATES.has(k) ? new Date(v).toISOString() : show(v));
  return (Object.keys(a) as (keyof Fields)[])
    .map((k) => ({ field: k, from: norm(k, a[k]), to: norm(k, b[k]) }))
    .filter((c) => c.from !== c.to);
}

export async function update(db: PoolClient, me: Principal, id: string, input: Partial<OutageInput> & { expectedVersion?: number }) {
  const before = await lockOutage(db, me, id, input.expectedVersion);
  await ensureRight(db, me, 'outages.register', before);
  if (before.state !== 'draft') throw badState(before);
  const old = fieldsOf(before);
  const pick = (k: 'plannedStartAt' | 'actualStartAt' | 'plannedEndAt') => (input[k] === undefined ? old[k] : input[k]!);
  const next: Fields = {
    resource: input.resource ?? old.resource, kind: input.kind ?? old.kind,
    reason: input.reason === undefined ? old.reason : text(input.reason, 'причину'),
    sourceKind: input.source?.kind ?? old.sourceKind, sourceNote: input.source ? input.source.note?.trim() || null : old.sourceNote,
    serviceId: input.serviceId ?? old.serviceId,
    plannedStartAt: pick('plannedStartAt'), actualStartAt: pick('actualStartAt'), plannedEndAt: pick('plannedEndAt'),
  };
  if (!(await getService(db, next.serviceId))) throw badRequest('Служба не найдена');
  checkPeriod(next);
  const places: Placed[] = input.places ? await placed(db, input.places) : before.places;
  await ensureRight(db, me, 'outages.register', { serviceId: next.serviceId, places });
  await repo.lockResource(db, me.orgId, next.resource);
  await ensureUnique(db, next.resource, places, next, before);
  await repo.updateFields(db, id, next);
  if (input.places) {
    await repo.clearDraftPlaces(db, id);
    await repo.insertPlaces(db, me.orgId, id, places);
  }
  const changes = changesOf(old, next);
  await addHistory(db, me.orgId, id, me.userId, 'updated', { changes, places: input.places ? places.map(placeRef) : [] });
  await journal(db, me, id, 'updated', { fields: changes.map((c) => c.field), places: Boolean(input.places) });
  return (await repo.getOutage(db, id))!;
}

/** Дополнить домами, подъездами, стояками. У подтверждённой записи новые места ждут своего подтверждения. */
export async function addPlaces(db: PoolClient, me: Principal, id: string, input: { places: PlaceInput[]; expectedVersion?: number }) {
  const o = await lockOutage(db, me, id, input.expectedVersion);
  if (o.state !== 'draft' && o.state !== 'confirmed') throw badState(o);
  const all = await placed(db, input.places);
  await ensureRight(db, me, 'outages.register', { serviceId: o.serviceId, places: [...o.places, ...all] });
  const whole = (u: Unit) => o.places.some((p) => p.houseId === u.houseId && p.part === 'house' && !p.restoredAt);
  const fresh = all.filter((u) => !whole(u) && !o.places.some((p) => sameUnit(p, u)));
  if (!fresh.length) {
    const back = all.some((u) => o.places.some((p) => p.restoredAt && sameUnit(p, u)));
    throw conflict(back ? 'Здесь уже отметили восстановление. Пропало снова — зарегистрируйте новое отключение' : 'Эти места в записи уже есть', 'nothing_new');
  }
  await repo.lockResource(db, me.orgId, o.resource);
  await ensureUnique(db, o.resource, fresh, o, o);
  await repo.insertPlaces(db, me.orgId, id, fresh);
  await repo.touch(db, id);
  await addHistory(db, me.orgId, id, me.userId, 'places_added', { places: fresh.map(placeRef) });
  await journal(db, me, id, 'places_added', { places: fresh.length });
  return (await repo.getOutage(db, id))!;
}
