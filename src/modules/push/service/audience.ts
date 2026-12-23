// Кому уведомление о событии журнала. Только сотрудникам; сам автор действия уведомление не получает.
import type { PoolClient } from 'pg';
import type { RecentEntry } from '../../journal/index.ts';
import { peopleWithRole, staffOfService, type StaffRef } from '../../people/index.ts';
import { hasPermission } from '../../rights/index.ts';
import { dispatchersAt, dutyChain } from '../../services/index.ts';
import type { PushBrief } from '../../tasks/index.ts';
import type { PushKind } from './kinds.ts';

export interface Delivery {
  kind: PushKind;
  to: string[];
  level?: number;
}

export const ACTIONS = [
  'tasks.created', 'tasks.assign', 'tasks.classify', 'tasks.transfer', 'tasks.return', 'tasks.complete',
  'tasks.escalated', 'tasks.possible_emergency', 'tasks.resident_message',
  'tasks.handover_requested', 'tasks.handover_declined', 'tasks.handover_dispute', 'tasks.handover_emergency', 'tasks.handover_worker', 'tasks.handover_kept',
];

const ids = (list: StaffRef[]) => list.map((p) => p.id);

/** Мастера и начальники службы с правом (назначать, принимать работу). */
async function leads(db: PoolClient, serviceId: string, permission: string): Promise<string[]> {
  const staff = await staffOfService(db, serviceId);
  return ids(staff.filter((p) => (p.position === 'master' || p.position === 'chief') && hasPermission(p.roles, permission)));
}

/** Кто сейчас вправе принять работу: доступные, а если таких нет — все. Исполнителю не шлём: свою работу он не примет. */
async function acceptors(db: PoolClient, task: PushBrief): Promise<string[]> {
  const all = (await dutyChain(db, task.serviceId)).acceptors.filter((p) => p.personId !== task.assigneeId);
  const free = all.filter((p) => p.available);
  return (free.length ? free : all).map((p) => p.personId);
}

/** Подъём: 1 — мастерам службы (нет мастера — начальнику), 2 — начальнику службы, 3 — директору. */
async function escalationTargets(db: PoolClient, serviceId: string, level: number): Promise<string[]> {
  if (level >= 3) return ids(await peopleWithRole(db, 'director'));
  const staff = await staffOfService(db, serviceId);
  const by = (pos: string) => ids(staff.filter((p) => p.position === pos));
  if (level === 2) return by('chief');
  const masters = by('master');
  return masters.length ? masters : by('chief');
}

/** Новая задача или новая служба: есть исполнитель — ему; нет — тем, кто назначает в службе. */
async function delivered(db: PoolClient, task: PushBrief, d: Record<string, unknown>): Promise<Delivery | null> {
  const assignee = typeof d.assigneeId === 'string' ? d.assigneeId : null;
  if (assignee) return { kind: 'assigned', to: [assignee] };
  if (d.attentionReason === 'unknown_topic' || d.attentionReason === 'no_area') return null; // это работа диспетчера в панели
  if (task.status !== 'new') return null;
  return { kind: 'unassigned', to: await leads(db, task.serviceId, 'tasks.assign') };
}

/** Передача между службами: принимающей — просьба, диспетчеру — спор и авария, прежнему исполнителю — что заявка ушла. */
async function handoverDelivery(db: PoolClient, e: RecentEntry): Promise<Delivery | null> {
  const d = e.details;
  const text = (v: unknown) => (typeof v === 'string' ? [v] : []);
  if (e.action === 'tasks.handover_worker') return { kind: 'handover_moved', to: text(d.formerId) };
  if (e.action === 'tasks.handover_kept') return { kind: 'handover_kept', to: text(d.requestedBy) };
  if (e.action !== 'tasks.handover_requested' || d.cause) {
    return { kind: e.action === 'tasks.handover_emergency' ? 'emergency' : 'handover_dispute', to: (await dispatchersAt(db)).personIds };
  }
  const chain = await dutyChain(db, String(d.serviceId));
  return { kind: 'handover_request', to: [...chain.chiefs, ...chain.deputies].filter((p) => p.available).map((p) => p.personId) };
}

export async function deliveryFor(db: PoolClient, e: RecentEntry, task: PushBrief): Promise<Delivery | null> {
  const d = e.details;
  if (e.action.startsWith('tasks.handover_')) return handoverDelivery(db, e);
  switch (e.action) {
    case 'tasks.created':
    case 'tasks.classify':
    case 'tasks.transfer':
      return delivered(db, task, d);
    case 'tasks.assign':
      return typeof d.assigneeId === 'string' ? { kind: 'assigned', to: [d.assigneeId] } : null;
    case 'tasks.return':
      return task.assigneeId ? { kind: 'returned', to: [task.assigneeId] } : null;
    case 'tasks.complete':
      return { kind: 'review', to: await acceptors(db, task) };
    case 'tasks.escalated': {
      const level = Number(d.to ?? 0);
      return level > 0 ? { kind: 'escalated', level, to: await escalationTargets(db, task.serviceId, level) } : null;
    }
    case 'tasks.possible_emergency':
      return { kind: 'emergency', to: await escalationTargets(db, task.serviceId, 2) };
    case 'tasks.resident_message':
      return { kind: 'resident_reply', to: task.assigneeId ? [task.assigneeId] : await leads(db, task.serviceId, 'tasks.assign') };
    default:
      return null;
  }
}
