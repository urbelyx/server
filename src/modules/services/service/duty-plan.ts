import type { PoolClient } from 'pg';
import { dbNow } from '../../../db/clock.ts';
import { badRequest, conflict, forbidden, fromDbError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { membershipOf } from '../../people/index.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { lockSchedule } from '../repo/absences.ts';
import * as repo from '../repo/duty.ts';
import { getVisible } from './services.ts';

const DAY = 24 * 3600 * 1000;
const AHEAD = 93 * DAY;
const ms = (t: string) => new Date(t).getTime();
const byStart = (a: repo.Span, b: repo.Span) => ms(a.startsAt) - ms(b.startsAt);

async function ensureManages(db: PoolClient, me: Principal, serviceId: string): Promise<void> {
  await getVisible(db, me, serviceId);
  if (!allowsService(me, 'duty.manage', serviceId)) throw forbidden();
}

function checked(input: repo.Span[], now: string): repo.Span[] {
  const spans = [...input].sort(byStart);
  for (const [i, s] of spans.entries()) {
    const long = ms(s.endsAt) - ms(s.startsAt);
    if (!(long > 0 && long <= 7 * DAY)) throw badRequest('Смена должна заканчиваться позже начала и быть не длиннее 7 суток');
    if (ms(s.endsAt) <= ms(now)) throw badRequest('Смены вперёд нельзя поставить на прошедшее время');
    if (i > 0 && ms(spans[i - 1]!.endsAt) > ms(s.startsAt)) throw badRequest('Смены пересекаются между собой');
  }
  if (ms(spans.at(-1)!.startsAt) - ms(spans[0]!.startsAt) > AHEAD) throw badRequest('Смены можно поставить не больше чем на три месяца');
  return spans;
}

const details = (serviceId: string, spans: repo.Span[]) => ({ serviceId, count: spans.length,
  from: new Date(spans[0]!.startsAt).toISOString(), to: new Date(spans.at(-1)!.startsAt).toISOString() });

/** Смены вперёд одной операцией: или все, или ни одной. Дни отсутствия и занятое время пропускаем и считаем. */
export async function plan(db: PoolClient, me: Principal, serviceId: string, input: { personId: string; shifts: repo.Span[] }) {
  await ensureManages(db, me, serviceId);
  const spans = checked(input.shifts, await dbNow(db));
  if (!(await membershipOf(db, input.personId, serviceId))) throw conflict('Сотрудник не состоит в этой службе или неактивен');
  await lockSchedule(db, input.personId);
  const fates = await repo.fates(db, serviceId, input.personId, spans);
  const free = spans.filter((_, i) => fates[i] === 'free');
  if (free.length) {
    await repo.insertShifts(db, me.orgId, serviceId, input.personId, free).catch((e) => Promise.reject(fromDbError(e) ?? e));
    await record(db, { orgId: me.orgId, actorId: me.userId, action: 'duty.planned', objectType: 'person', objectId: input.personId, details: details(serviceId, free) });
  }
  const count = (f: repo.Fate) => fates.filter((x) => x === f).length;
  return { created: free.length, same: count('same'), busy: count('busy'), away: count('away') };
}

/** Убрать будущие смены. Ровно те, что видел человек: поставленную за это время чужую смену не заденем. */
export async function removeAhead(db: PoolClient, me: Principal, serviceId: string, input: { personId: string; shiftIds: string[] }) {
  await ensureManages(db, me, serviceId);
  await lockSchedule(db, input.personId);
  const { gone, started } = await repo.deleteAhead(db, serviceId, input.personId, input.shiftIds, await dbNow(db));
  if (gone.length) {
    await record(db, { orgId: me.orgId, actorId: me.userId, action: 'duty.unplanned', objectType: 'person', objectId: input.personId, details: details(serviceId, gone.sort(byStart)) });
  }
  return { removed: gone.length, started };
}
