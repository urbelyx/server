// Кому можно решать по отчёту.
import type { Queryable } from '../../../db/pool.ts';
import { forbidden, HttpError } from '../../../http/errors.ts';
import { allowsService, roleScopeOf, type Principal } from '../../rights/index.ts';
import { dutyChain, type ResponsiblePerson } from '../../services/index.ts';
import { canAccept } from './access.ts';

const positionIn = (me: Principal, serviceId: string) => me.memberships.find((m) => m.serviceId === serviceId)?.position;

/** Принимает тот же круг, что и обычную работу: начальник службы, его заместитель, мастер с поручением (core.delegations). */
export const mayAccept = (me: Principal, serviceId: string): boolean => canAccept(me, { serviceId, assigneeId: null });

/** Разобрать отчёт (забрать у молчащего работника, написать заключение) может и мастер: права приёмки для этого не нужно. */
export const mayReview = (me: Principal, serviceId: string): boolean =>
  mayAccept(me, serviceId) || (allowsService(me, 'tasks.assign', serviceId) && ['chief', 'master'].includes(positionIn(me, serviceId) ?? ''));

interface Parties {
  authorId: string;
  serviceId: string;
  assigneeId: string | null;
}

/** Свой отчёт и отчёт предшественника по своей же заявке решать нельзя. */
const interested = (personId: string, p: Parties): boolean => p.authorId === personId || p.assigneeId === personId;
export const isInterested = (me: Principal, p: Parties): boolean => interested(me.userId, p);

/** Принимающие по службам на эту минуту. */
export type Acceptors = ReadonlyMap<string, readonly ResponsiblePerson[]>;

const organizes = (me: Principal): boolean => roleScopeOf(me, 'tasks.assign') === 'org';

/** Цепочки нужны только диспетчеру: остальным хватает собственных прав, лишних запросов не делаем. */
export async function acceptorsFor(db: Queryable, me: Principal, serviceIds: readonly string[]): Promise<Acceptors> {
  const out = new Map<string, readonly ResponsiblePerson[]>();
  if (organizes(me)) for (const id of new Set(serviceIds)) out.set(id, (await dutyChain(db, id)).acceptors);
  return out;
}

/**
 * Повторную проверку назначает тот, кто принимает работу. Диспетчер — только когда решать некому: ни одного доступного
 * начальника, заместителя или мастера с поручением, кроме автора отчёта и исполнителя заявки (решение владельца 23.12, U47).
 */
export function mayRecheck(me: Principal, p: Parties, acceptors: Acceptors): boolean {
  if (isInterested(me, p)) return false;
  if (mayAccept(me, p.serviceId)) return true;
  const chain = acceptors.get(p.serviceId);
  return organizes(me) && !!chain && !chain.some((a) => a.available && !interested(a.personId, p));
}

export function ensureMayAccept(me: Principal, p: Parties): void {
  if (!mayAccept(me, p.serviceId)) throw forbidden();
  if (isInterested(me, p)) throw new HttpError(403, 'own_work', 'По своей работе решение принимает другой ответственный');
}
