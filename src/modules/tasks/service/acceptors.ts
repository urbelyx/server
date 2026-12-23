// Кому можно решать по отчёту. Одно место: сюда подключается общая очерёдность начальник → заместитель → мастер с поручением.
import { forbidden, HttpError } from '../../../http/errors.ts';
import { allowsService, type Principal } from '../../rights/index.ts';

const positionIn = (me: Principal, serviceId: string) => me.memberships.find((m) => m.serviceId === serviceId)?.position;

/**
 * Принимает работу начальник службы (решение владельца 23.12.2026). Заместитель и мастер с поручением появятся вместе
 * с замещением; до него мастер отчёт разбирает, но не принимает. Директор и диспетчер не принимают.
 */
export const mayAccept = (me: Principal, serviceId: string): boolean =>
  allowsService(me, 'tasks.confirm', serviceId) && positionIn(me, serviceId) === 'chief';

/** Разобрать отчёт (забрать у молчащего работника, написать заключение) может и мастер. */
export const mayReview = (me: Principal, serviceId: string): boolean =>
  allowsService(me, 'tasks.confirm', serviceId) && ['chief', 'master'].includes(positionIn(me, serviceId) ?? '');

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
