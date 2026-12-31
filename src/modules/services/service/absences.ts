import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import type { Queryable } from '../../../db/pool.ts';
import { badRequest, conflict, forbidden, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { membershipOf } from '../../people/index.ts';
import { allowsService, scopeOf, serviceFilter, servicesWith, type Principal } from '../../rights/index.ts';
import * as repo from '../repo/absences.ts';
import { reasonSeenFor } from './absence-reason.ts';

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
  const items = await repo.listAbsences(db, { from, to, personId: q.personId, serviceIds });
  const seen = await reasonSeenFor(db, me, items.map((a) => a.personId));
  return { items: items.map((a) => (seen(a.personId) ? a : withoutReason(a))) };
}

function withoutReason(a: repo.Absence): Omit<repo.Absence, 'kind' | 'note'> {
  const out: Partial<repo.Absence> = { ...a };
  delete out.kind;
  delete out.note;
  return out as Omit<repo.Absence, 'kind' | 'note'>;
}

/** Отмечать отсутствие: охват org — любому, service — сотруднику своей службы. */
async function ensureManages(db: PoolClient, me: Principal, personId: string): Promise<void> {
  if (scopeOf(me, 'duty.manage') === 'org') return;
  for (const serviceId of servicesWith(me, 'duty.manage')) {
    if ((await membershipOf(db, personId, serviceId)) && allowsService(me, 'duty.manage', serviceId)) return;
  }
  throw forbidden();
}

/** Из базы время приходит объектом Date: Date.parse от него теряет миллисекунды, поэтому только так. */
const ms = (t: string) => new Date(t).getTime();

const checkSpan = (startsAt: string, endsAt: string) => {
  const span = ms(endsAt) - ms(startsAt);
  if (!(span > 0 && span <= 366 * DAY)) throw badRequest('Конец позже начала и не дальше чем через 366 дней');
};

export async function create(db: PoolClient, me: Principal, input: Omit<repo.Absence, 'id' | 'personName' | 'createdBy' | 'createdAt'>) {
  checkSpan(input.startsAt, input.endsAt);
  await ensureManages(db, me, input.personId);
  await repo.lockSchedule(db, input.personId);
  const same = await repo.sameAbsence(db, input);
  if (same) return same;
  const id = await repo.insertAbsence(db, me.orgId, me.userId, input).catch((e: { code?: string }) =>
    Promise.reject(e.code === '23503' ? notFound() : e));
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'absences.created', objectType: 'absence', objectId: id, details: { personId: input.personId, kind: input.kind } });
  return (await repo.getAbsence(db, id))!;
}

/** Продлить или закончить раньше: меняется конец той же записи, поэтому дня без отметки не возникает. */
export async function changeEnd(db: PoolClient, me: Principal, id: string, input: { endsAt: string; expectedEndsAt: string }) {
  const a = await repo.getAbsence(db, id);
  if (!a) throw notFound();
  await ensureManages(db, me, a.personId);
  checkSpan(a.startsAt, input.endsAt);
  if (!(await repo.moveEnd(db, id, input.expectedEndsAt, input.endsAt))) {
    // Повтор после обрыва связи: первый запрос дошёл, конец уже такой, как просят.
    const now = await repo.getAbsence(db, id);
    if (!now) throw notFound();
    if (ms(now.endsAt) === ms(input.endsAt)) return now;
    throw conflict('Срок уже изменили, пока вы его смотрели. Обновите календарь и повторите', 'stale_version');
  }
  if (ms(input.endsAt) !== ms(input.expectedEndsAt)) {
    await record(db, { orgId: me.orgId, actorId: me.userId, action: 'absences.updated', objectType: 'absence', objectId: id,
      details: { personId: a.personId, kind: a.kind, from: new Date(a.endsAt).toISOString(), to: new Date(input.endsAt).toISOString() } });
  }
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
