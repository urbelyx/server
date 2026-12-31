import { forbidden, HttpError } from '../../../http/errors.ts';
import { allowsService, delegatedIn, hasPermission, ownIn, ownServices, roleScopeOf, serviceFilter, servicesWith, type Principal } from '../../rights/index.ts';
import type { ListScope } from '../repo/list.ts';

interface TaskRef {
  serviceId: string;
  assigneeId: string | null;
  status?: string;
  quiet?: boolean;
  outage?: { link: string } | null;
}

/** Может ли сотрудник действовать с правом над задачей: own — только своя, service — службы, где право действует (rights/positions.ts), org — любая. */
export function allows(me: Principal, permission: string, task: TaskRef): boolean {
  if (task.assigneeId === me.userId && ownIn(me, permission, task.serviceId)) return true;
  return allowsService(me, permission, task.serviceId);
}

export function ensure(me: Principal, permission: string, task: TaskRef): void {
  if (!allows(me, permission, task)) throw forbidden();
}

/**
 * Принять работу (или вернуть) вправе начальник этой службы, его заместитель и мастер с поручением.
 * Роль начальника действует только там, где он начальник, а не во всех своих службах.
 */
export function canAccept(me: Principal, task: TaskRef): boolean {
  const chief = me.memberships.some((m) => m.serviceId === task.serviceId && m.position === 'chief');
  return (chief && hasPermission(me.roles, 'tasks.confirm')) || delegatedIn(me, 'tasks.confirm', task.serviceId);
}

/** Просить о передаче и отвечать на неё за службу: её начальник или действующий заместитель (решение владельца 23.12). */
export function canHandOver(me: Principal, serviceId: string): boolean {
  const chief = me.memberships.some((m) => m.serviceId === serviceId && m.position === 'chief');
  return (chief && hasPermission(me.roles, 'tasks.handover')) || delegatedIn(me, 'tasks.handover', serviceId);
}

export const handoverServices = (me: Principal): string[] => servicesWith(me, 'tasks.handover').filter((id) => canHandOver(me, id));

/** Диспетчер: решает споры и передаёт сразу, без подтверждения. */
export const settlesHandovers = (me: Principal): boolean => roleScopeOf(me, 'tasks.handover') === 'org';

/** Делит обращение на заявки тоже только диспетчер (решение владельца 25.12.2026). */
export const isDispatcher = settlesHandovers;

/** Служба меняется в обход подтверждения — так может только диспетчер. */
export function ensureDirect(me: Principal, from: string, to: string): void {
  if (from !== to && !settlesHandovers(me)) {
    throw new HttpError(403, 'needs_confirmation', 'В другую службу заявка уходит после её согласия. Попросите о передаче');
  }
}

/**
 * Задача в очереди своей службы: новая, без исполнителя, не «тихая». Нужны право tasks.complete и место в службе.
 * Ждёт проверки связи с отключением — сначала решает диспетчер.
 * Взять её можно, если не мешает подбор (open-tasks.ts), а видна до взятия она только кратко.
 */
export function inQueue(me: Principal, task: TaskRef): boolean {
  return (
    hasPermission(me.roles, 'tasks.complete') &&
    me.memberships.some((m) => m.serviceId === task.serviceId) &&
    task.status === 'new' && task.assigneeId === null && !task.quiet && task.outage?.link !== 'check'
  );
}

/**
 * Видна ли задача целиком — с квартирой, телефоном, текстом, фото и историей: только по охвату tasks.view.
 * Работник видит назначенные ему; то, что он может взять, — в кратком виде (repo/brief.ts). Одно место на всё ядро.
 */
export const canView = (me: Principal, task: TaskRef) => allows(me, 'tasks.view', task);

/** Фильтр списка задач по охвату tasks.view. */
export function listScope(me: Principal): ListScope {
  if (serviceFilter(me, 'tasks.view') === null) return { serviceIds: null, assigneeId: null };
  const serviceIds = servicesWith(me, 'tasks.view');
  const own = ownServices(me, 'tasks.view');
  if (own === null) return serviceIds.length ? { serviceIds, assigneeId: me.userId, either: true } : { serviceIds: null, assigneeId: me.userId };
  // Мастер помогает в другой службе работником: своя служба целиком, в той — только его заявки.
  const mine = own.filter((id) => !serviceIds.includes(id));
  return mine.length ? { serviceIds, assigneeId: me.userId, assigneeIn: mine, either: true } : { serviceIds, assigneeId: null };
}
