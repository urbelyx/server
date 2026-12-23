// Кому можно решать по отчёту.
import { forbidden, HttpError } from '../../../http/errors.ts';
import { allowsService, roleScopeOf, type Principal } from '../../rights/index.ts';
import { canAccept } from './access.ts';

const positionIn = (me: Principal, serviceId: string) => me.memberships.find((m) => m.serviceId === serviceId)?.position;

/** Принимает тот же круг, что и обычную работу: начальник службы, его заместитель, мастер с поручением (core.delegations). */
export const mayAccept = (me: Principal, serviceId: string): boolean => canAccept(me, { serviceId, assigneeId: null });

/** Разобрать отчёт (забрать у молчащего работника, написать заключение) может и мастер: права приёмки для этого не нужно. */
export const mayReview = (me: Principal, serviceId: string): boolean =>
  mayAccept(me, serviceId) || (allowsService(me, 'tasks.assign', serviceId) && ['chief', 'master'].includes(positionIn(me, serviceId) ?? ''));

/** Назначает тот, кто принимает работу; принимать некому — проверку организует диспетчер, сам он ничего не принимает. */
export const mayRecheck = (me: Principal, serviceId: string): boolean =>
  mayAccept(me, serviceId) || roleScopeOf(me, 'tasks.assign') === 'org';

interface Parties {
  authorId: string;
  serviceId: string;
  assigneeId: string | null;
}

/** Свой отчёт и отчёт предшественника по своей же заявке решать нельзя. */
export const isInterested = (me: Principal, p: Parties): boolean => p.authorId === me.userId || p.assigneeId === me.userId;

export function ensureMayAccept(me: Principal, p: Parties): void {
  if (!mayAccept(me, p.serviceId)) throw forbidden();
  if (isInterested(me, p)) throw new HttpError(403, 'own_work', 'По своей работе решение принимает другой ответственный');
}
