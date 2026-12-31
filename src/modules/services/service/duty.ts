import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import { badRequest, conflict, forbidden, fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { membershipOf } from '../../people/index.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { absentAt, lockSchedule } from '../repo/absences.ts';
import * as repo from '../repo/duty.ts';
import { getVisible } from './services.ts';

const WEEK = 7 * 24 * 3600 * 1000;

export async function list(db: PoolClient, me: Principal, serviceId: string, from?: string, to?: string) {
  await getVisible(db, me, serviceId);
  const start = from ?? new Date().toISOString();
  const end = to ?? new Date(Date.parse(start) + WEEK).toISOString();
  if (Date.parse(end) <= Date.parse(start)) throw badRequest('Конец периода раньше начала');
  // Имена — только тому, кому видны сотрудники службы: работник чужих имён в графике не видел и раньше.
  return repo.listShifts(db, serviceId, start, end, allowsService(me, 'people.view', serviceId));
}

/** Смены сейчас без отсутствующих (отпуск, больничный и т. п. важнее графика). */
async function presentNow(db: PoolClient, serviceId: string) {
  const at = await dbNow(db);
  const shifts = await repo.onDutyAt(db, serviceId, at);
  const absent = await absentAt(db, shifts.map((s) => s.personId), at);
  return shifts.filter((s) => !absent.has(s.personId));
}

export async function now(db: PoolClient, me: Principal, serviceId: string) {
  await getVisible(db, me, serviceId);
  return presentNow(db, serviceId);
}

export interface ShiftInput {
  personId: string;
  startsAt: string;
  endsAt: string;
}

/** В журнал: чья смена и когда. Убранной смены в базе уже нет, узнать это больше негде. */
const about = (s: repo.DutyShift) => ({ serviceId: s.serviceId, personId: s.personId, startsAt: new Date(s.startsAt).toISOString(), endsAt: new Date(s.endsAt).toISOString() });

export async function create(db: PoolClient, me: Principal, serviceId: string, s: ShiftInput) {
  await getVisible(db, me, serviceId);
  if (!allowsService(me, 'duty.manage', serviceId)) throw forbidden();
  const span = Date.parse(s.endsAt) - Date.parse(s.startsAt);
  if (!(span > 0 && span <= WEEK)) throw badRequest('Смена должна заканчиваться позже начала и быть не длиннее 7 суток');
  await lockSchedule(db, s.personId);
  if (!(await membershipOf(db, s.personId, serviceId))) throw conflict('Сотрудник не состоит в этой службе или неактивен');
  const same = await repo.sameShift(db, { serviceId, ...s });
  if (same) return same;
  const shift = await repo.insertShift(db, me.orgId, { serviceId, ...s }).catch((e) => Promise.reject(fromDbError(e) ?? e));
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'duty.created', objectType: 'duty_shift', objectId: shift.id, details: about(shift) });
  return shift;
}

export async function remove(db: PoolClient, me: Principal, serviceId: string, id: string): Promise<void> {
  await getVisible(db, me, serviceId);
  if (!allowsService(me, 'duty.manage', serviceId)) throw forbidden();
  const gone = await repo.deleteShift(db, serviceId, id);
  if (!gone) throw notFound();
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'duty.deleted', objectType: 'duty_shift', objectId: id, details: about(gone) });
}

/** Для доставки задач: кто дежурит в службе сейчас, без проверки прав (решает ядро). */
export async function onDutyNow(db: PoolClient, serviceId: string): Promise<string[]> {
  return (await presentNow(db, serviceId)).map((s) => s.personId);
}
