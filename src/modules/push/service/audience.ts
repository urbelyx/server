// Кому уведомление о событии журнала. Только сотрудникам; сам автор действия уведомление не получает.
import type { PoolClient } from 'pg';
import type { RecentEntry } from '../../journal/index.ts';
import { staffOfService, type StaffRef } from '../../people/index.ts';
import { hasPermission } from '../../rights/index.ts';
import { dispatchersAt, dutyChain } from '../../services/index.ts';
import { stillOffered, type PushBrief } from '../../tasks/index.ts';
import type { PushKind } from './kinds.ts';

export interface Delivery {
  kind: PushKind;
  to: string[];
}

/** Разовые события. Авария, просрочка, неизвестная тема и приёмка — сигналы (modules/signals): их принимают и повторяют. */
export const ACTIONS = [
  'tasks.created', 'tasks.assign', 'tasks.classify', 'tasks.transfer', 'tasks.outage_repair', 'tasks.return', 'tasks.resident_message', 'tasks.note',
  'tasks.offered', 'tasks.offers_closed', 'tasks.handover_emergency', 'tasks.handover_worker', 'tasks.handover_kept', 'tasks.wait_ended',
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
const DISPATCHER_ONLY = new Set(['unknown_topic', 'no_area', 'foreign_house', 'house_unclear', 'work_conflict']);

/** Назначенному. Пока уведомление ждало связи, заявку могли передать: прежнему сообщать уже не о чем. */
const toAssignee = (task: PushBrief, id: string): Delivery | null => (id === task.assigneeId ? { kind: 'assigned', to: [id] } : null);

/** Новая задача или новая служба: есть исполнитель — ему; нет — тем, кто назначает в службе. */
async function delivered(db: PoolClient, task: PushBrief, d: Record<string, unknown>): Promise<Delivery | null> {
  const assignee = typeof d.assigneeId === 'string' ? d.assigneeId : null;
  if (assignee) return toAssignee(task, assignee);
  if (d.outageLink) return null; // ждёт проверки связи с отключением — тоже диспетчер
  if (DISPATCHER_ONLY.has(String(d.attentionReason))) return null;
  if (task.status !== 'new') return null;
  if (d.dispatch === true) return null; // раздаёт подбор: людей позовёт его сигнал, если никто не примет
  if (task.hazard) return null; // об опасности уже зовёт сигнал «авария» (modules/signals)
  return { kind: 'unassigned', to: await leads(db, task.serviceId, 'tasks.assign') };
}

/** Передача между службами. Просьбу и спор ведут сигналы; здесь — прежний исполнитель, просивший и авария диспетчеру. */
async function handoverDelivery(db: PoolClient, e: RecentEntry): Promise<Delivery> {
  const text = (v: unknown) => (typeof v === 'string' ? [v] : []);
  if (e.action === 'tasks.handover_worker') return { kind: 'handover_moved', to: text(e.details.formerId) };
  if (e.action === 'tasks.handover_kept') return { kind: 'handover_kept', to: text(e.details.requestedBy) };
  return { kind: 'handover_emergency', to: (await dispatchersAt(db)).personIds };
}

/** Запись исполнителя — тем, кто назначает в службе; назначать некому — диспетчерам. Запись руководителя — исполнителю. */
async function noteDelivery(db: PoolClient, task: PushBrief, authorId: string | null): Promise<Delivery> {
  const heads = await leads(db, task.serviceId, 'tasks.assign');
  if (task.assigneeId && task.assigneeId !== authorId && authorId && heads.includes(authorId)) {
    return { kind: 'task_note', to: [task.assigneeId] };
  }
  const to = heads.filter((id) => id !== authorId);
  return { kind: 'task_note', to: to.length ? to : (await dispatchersAt(db)).personIds };
}

/** Пришёл день возврата: исполнителю, а его нет — руководителям службы, иначе о заявке не вспомнит никто. */
async function waitDelivery(db: PoolClient, task: PushBrief, away: boolean): Promise<Delivery> {
  if (!away && task.assigneeId) return { kind: 'wait_over', to: [task.assigneeId] };
  const heads = await leads(db, task.serviceId, 'tasks.assign');
  return { kind: 'wait_over_away', to: heads.length ? heads : (await dispatchersAt(db)).personIds };
}

export async function deliveryFor(db: PoolClient, e: RecentEntry, task: PushBrief): Promise<Delivery | null> {
  const d = e.details;
  if (e.action.startsWith('tasks.handover_')) return handoverDelivery(db, e);
  switch (e.action) {
    case 'tasks.created':
    case 'tasks.classify':
    case 'tasks.transfer':
    case 'tasks.outage_repair':
      return delivered(db, task, d);
    case 'tasks.assign':
      return typeof d.assigneeId === 'string' ? toAssignee(task, d.assigneeId) : null;
    case 'tasks.return':
      return task.assigneeId ? { kind: 'returned', to: [task.assigneeId] } : null;
    case 'tasks.resident_message':
      // Фото вместе с новой заявкой: о ней самой уже сообщили.
      if (d.first) return null;
      return { kind: 'resident_reply', to: task.assigneeId ? [task.assigneeId] : await leads(db, task.serviceId, 'tasks.assign') };
    case 'tasks.note':
      return noteDelivery(db, task, e.actorId);
    case 'tasks.wait_ended':
      // Снял человек или началась авария — о первом он знает сам, о второй зовёт сигнал.
      return d.endReason === 'expired' ? waitDelivery(db, task, d.away === true) : null;
    case 'tasks.offered':
      return task.status === 'new' ? { kind: 'offer', to: await stillOffered(db, task.id, idsIn(d.personIds)) } : null;
    case 'tasks.offers_closed':
      return { kind: 'offer_closed', to: idsIn(d.personIds) };
    default:
      return null;
  }
}
