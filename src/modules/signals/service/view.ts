import type { PoolClient } from 'pg';
import { notFound } from '../../../http/errors.ts';
import { allowsService, hasPermission, serviceFilter, type Principal } from '../../rights/index.ts';
import type { SignalKind } from '../../settings/index.ts';
import * as repo from '../repo/list.ts';
import { inOrder, lastAt } from './dangers.ts';

const TITLE: Partial<Record<SignalKind, string>> = { outage_check: 'Уточните отключение' };

const isMine = (me: Principal, s: repo.ListedSignal) => s.acceptedBy?.id === me.userId || s.recipients.some((r) => r.personId === me.userId);
const sees = (me: Principal, s: repo.ListedSignal) => s.assigneeId === me.userId || allowsService(me, 'tasks.view', s.serviceId);

/** Принять может получатель или тот, кто вправе назначать в службе. */
export const mayAccept = (me: Principal, s: { serviceId: string }, recipient: boolean): boolean =>
  recipient || allowsService(me, 'tasks.assign', s.serviceId);

/** Что видит сотрудник: адрес — только у задачи, которая ему и так видна; кнопки — по праву и состоянию. */
export function present(me: Principal, s: repo.ListedSignal) {
  const { endedAt } = s;
  const mine = isMine(me, s);
  const open = endedAt === null;
  const lead = allowsService(me, 'tasks.assign', s.serviceId);
  return {
    ...s, dangers: inOrder(s.dangers), dangerAt: lastAt(s.dangers), assigneeId: undefined, title: s.title ?? TITLE[s.kind] ?? 'Сигнал', addressText: sees(me, s) ? s.addressText : null,
    state: !open ? 'ended' : s.acceptedBy ? 'accepted' : 'open', mine,
    canAccept: open && !s.acceptedBy && mayAccept(me, s, mine),
    canRelease: open && s.acceptedBy !== null && (s.acceptedBy.id === me.userId || lead),
    canConfirm: open && s.kind === 'emergency' && lead,
  };
}

export interface ListInput {
  scope?: 'mine' | 'all';
  state?: 'open' | 'ended';
  taskId?: string;
}

export async function list(db: PoolClient, me: Principal, q: ListInput) {
  const may = hasPermission(me.roles, 'tasks.view') || (me.standIns ?? []).length > 0;
  const rows = await repo.listSignals(db, {
    personId: me.userId, serviceIds: may ? serviceFilter(me, 'tasks.view') : [], mineOnly: q.scope !== 'all', ended: q.state === 'ended', taskId: q.taskId ?? null,
  });
  return { items: rows.map((s) => present(me, s)) };
}

export async function one(db: PoolClient, me: Principal, id: string) {
  const s = await repo.getSignal(db, id);
  if (!s) throw notFound();
  return present(me, s);
}
