import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import type { Queryable } from '../../../db/pool.ts';
import { badRequest, forbidden, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { membershipOf } from '../../people/index.ts';
import { allowsService, scopeOf, serviceFilter, servicesWith, type Principal } from '../../rights/index.ts';
import * as repo from '../repo/absences.ts';

const DAY = 24 * 3600 * 1000;

export interface AbsenceQuery {
  personId?: string;
  serviceId?: string;
  from?: string;
  to?: string;
}

export async function list(db: PoolClient, me: Principal, q: AbsenceQuery) {
  const from = q.from ?? new Date().toISOString();
  const to = q.to ?? new Date(Date.parse(from) + 31 * DAY).toISOString();
  if (Date.parse(to) <= Date.parse(from)) throw badRequest('Конец периода раньше начала');
  const mine = serviceFilter(me, 'services.view');
  if (q.serviceId && mine && !mine.includes(q.serviceId)) throw forbidden();
  const serviceIds = q.serviceId ? [q.serviceId] : mine;
  return { items: await repo.listAbsences(db, { from, to, personId: q.personId, serviceIds }) };
}

/** Отмечать отсутствие: охват org — любому, service — сотруднику своей службы. */
async function ensureManages(db: PoolClient, me: Principal, personId: string): Promise<void> {
  if (scopeOf(me, 'duty.manage') === 'org') return;
  for (const serviceId of servicesWith(me, 'duty.manage')) {
    if ((await membershipOf(db, personId, serviceId)) && allowsService(me, 'duty.manage', serviceId)) return;
  }
  throw forbidden();
}

export async function create(db: PoolClient, me: Principal, input: Omit<repo.Absence, 'id' | 'personName' | 'createdBy' | 'createdAt'>) {
  const span = Date.parse(input.endsAt) - Date.parse(input.startsAt);
  if (!(span > 0 && span <= 366 * DAY)) throw badRequest('Конец позже начала и не дальше чем через 366 дней');
  await ensureManages(db, me, input.personId);
  const id = await repo.insertAbsence(db, me.orgId, me.userId, input).catch((e: { code?: string }) =>
    Promise.reject(e.code === '23503' ? notFound() : e));
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'absences.created', objectType: 'absence', objectId: id, details: { personId: input.personId, kind: input.kind } });
  return (await repo.getAbsence(db, id))!;
}

export async function remove(db: PoolClient, me: Principal, id: string): Promise<void> {
  const a = await repo.getAbsence(db, id);
  if (!a) throw notFound();
  await ensureManages(db, me, a.personId);
  await repo.deleteAbsence(db, id);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'absences.deleted', objectType: 'absence', objectId: id, details: { personId: a.personId, kind: a.kind } });
}

/** Для доставки и нагрузки: кто из людей отсутствует сейчас (без проверки прав — решает ядро). */
export const absentNow = async (db: Queryable, personIds: string[], at?: string) => repo.absentAt(db, personIds, at ?? (await dbNow(db)));
