// Кому уведомление о событии журнала. Только сотрудникам; сам автор действия уведомление не получает.
import type { PoolClient } from 'pg';
import type { RecentEntry } from '../../journal/index.ts';
import { peopleWithRole, staffOfService, type StaffRef } from '../../people/index.ts';
import { hasPermission } from '../../rights/index.ts';
import { dutyChain } from '../../services/index.ts';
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
];

const ids = (list: StaffRef[]) => list.map((p) => p.id);

/** Мастера, начальники и заместители службы с правом (назначать, принимать работу). */
async function leads(db: PoolClient, serviceId: string, permission: string): Promise<string[]> {
  const staff = await staffOfService(db, serviceId);
  const own = ids(staff.filter((p) => (p.position === 'master' || p.position === 'chief') && hasPermission(p.roles, permission)));
  const deputies = (await dutyChain(db, serviceId)).deputies.filter((p) => p.available).map((p) => p.personId);
  return [...new Set([...own, ...deputies])];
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

export async function deliveryFor(db: PoolClient, e: RecentEntry, task: PushBrief): Promise<Delivery | null> {
  const d = e.details;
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
