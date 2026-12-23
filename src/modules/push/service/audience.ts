// Кому уведомление о событии журнала. Только сотрудникам; сам автор действия уведомление не получает.
import type { PoolClient } from 'pg';
import type { RecentEntry } from '../../journal/index.ts';
import { staffOfService, type StaffRef } from '../../people/index.ts';
import { hasPermission } from '../../rights/index.ts';
import { dutyChain } from '../../services/index.ts';
import { stillOffered, type PushBrief } from '../../tasks/index.ts';
import type { PushKind } from './kinds.ts';

export interface Delivery {
  kind: PushKind;
  to: string[];
}

/** Разовые события. Авария, просрочка, неизвестная тема и приёмка — сигналы (modules/signals): их принимают и повторяют. */
export const ACTIONS = [
  'tasks.created', 'tasks.assign', 'tasks.classify', 'tasks.transfer', 'tasks.outage_repair', 'tasks.return', 'tasks.resident_message',
  'tasks.offered', 'tasks.offers_closed',
];

const idsIn = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const ids = (list: StaffRef[]) => list.map((p) => p.id);

/** Мастера, начальники и заместители службы с правом (назначать, принимать работу). */
async function leads(db: PoolClient, serviceId: string, permission: string): Promise<string[]> {
  const staff = await staffOfService(db, serviceId);
  const own = ids(staff.filter((p) => (p.position === 'master' || p.position === 'chief') && hasPermission(p.roles, permission)));
  const deputies = (await dutyChain(db, serviceId)).deputies.filter((p) => p.available).map((p) => p.personId);
  return [...new Set([...own, ...deputies])];
}

/** Разбирает диспетчер в панели: тема, участок или хозяин дома не определены. */
const DISPATCHER_ONLY = new Set(['unknown_topic', 'no_area', 'foreign_house', 'house_unclear']);

/** Новая задача или новая служба: есть исполнитель — ему; нет — тем, кто назначает в службе. */
async function delivered(db: PoolClient, task: PushBrief, d: Record<string, unknown>): Promise<Delivery | null> {
  const assignee = typeof d.assigneeId === 'string' ? d.assigneeId : null;
  if (assignee) return { kind: 'assigned', to: [assignee] };
  if (d.outageLink) return null; // ждёт проверки связи с отключением — тоже диспетчер
  if (DISPATCHER_ONLY.has(String(d.attentionReason))) return null;
  if (task.status !== 'new') return null;
  if (task.hazard) return null; // об опасности уже зовёт сигнал «авария» (modules/signals)
  if (d.dispatch === true) return null; // раздаёт подбор: людей позовёт его сигнал, если никто не примет
  return { kind: 'unassigned', to: await leads(db, task.serviceId, 'tasks.assign') };
}

export async function deliveryFor(db: PoolClient, e: RecentEntry, task: PushBrief): Promise<Delivery | null> {
  const d = e.details;
  switch (e.action) {
    case 'tasks.created':
    case 'tasks.classify':
    case 'tasks.transfer':
    case 'tasks.outage_repair':
      return delivered(db, task, d);
    case 'tasks.assign':
      return typeof d.assigneeId === 'string' ? { kind: 'assigned', to: [d.assigneeId] } : null;
    case 'tasks.return':
      return task.assigneeId ? { kind: 'returned', to: [task.assigneeId] } : null;
    case 'tasks.resident_message':
      return { kind: 'resident_reply', to: task.assigneeId ? [task.assigneeId] : await leads(db, task.serviceId, 'tasks.assign') };
    case 'tasks.offered':
      return task.status === 'new' ? { kind: 'offer', to: await stillOffered(db, task.id, idsIn(d.personIds)) } : null;
    case 'tasks.offers_closed':
      return { kind: 'offer_closed', to: idsIn(d.personIds) };
    default:
      return null;
  }
}
