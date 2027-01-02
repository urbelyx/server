import type { PoolClient } from 'pg';
import { notFound } from '../../../http/errors.ts';
import { allowsService, hasPermission, roleScopeOf, serviceFilter, type Principal } from '../../rights/index.ts';
import type { SignalKind } from '../../settings/index.ts';
import { briefTitles } from '../../tasks/index.ts';
import type { HeldReport } from '../repo/dangers.ts';
import * as repo from '../repo/list.ts';
import { cardDangers, lastAt } from './dangers.ts';
import { versionOfAll } from './version.ts';
import { worksFor } from './works.ts';

const TITLE: Partial<Record<SignalKind, string>> = { outage_check: 'Уточните отключение', unparsed: 'Сообщение жителя не разобрано' };

const isMine = (me: Principal, s: repo.ListedSignal) => s.acceptedBy?.id === me.userId || s.recipients.some((r) => r.personId === me.userId);
const sees = (me: Principal, s: { assigneeId: string | null; serviceId: string }) => s.assigneeId === me.userId || allowsService(me, 'tasks.view', s.serviceId);

/** Видит работу всей организации, но никого не назначает: наблюдает и вызовы не останавливает (решение владельца 25.12.2026 о директоре). */
const observes = (me: Principal): boolean => roleScopeOf(me, 'tasks.view') === 'org' && !hasPermission(me.roles, 'tasks.assign');

/** Принять может тот, кто вправе назначать в службе, или получатель, кроме наблюдателя. */
export const mayAccept = (me: Principal, s: { serviceId: string }, recipient: boolean): boolean =>
  allowsService(me, 'tasks.assign', s.serviceId) || (recipient && !observes(me));

/** Что видит сотрудник: заголовок и адрес — только у задачи, которая ему и так видна, иначе вид работ; кнопки — по праву и состоянию. */
function present(me: Principal, s: repo.ListedSignal, brief: Map<string, string>, works: object[]) {
  const { endedAt } = s;
  const mine = isMine(me, s);
  const open = endedAt === null;
  const lead = allowsService(me, 'tasks.assign', s.serviceId);
  return {
    ...s, dangers: cardDangers(s.dangers, (r: HeldReport) => sees(me, r)), dangerAt: lastAt(s.dangers), dangersVersion: versionOfAll(s.dangers), assigneeId: undefined, works,
    title: (sees(me, s) ? s.title : brief.get(s.taskId ?? '')) ?? TITLE[s.kind] ?? 'Сигнал', addressText: sees(me, s) ? s.addressText : null,
    state: !open ? 'ended' : s.acceptedBy ? 'accepted' : 'open', mine,
    canAccept: open && !s.acceptedBy && mayAccept(me, s, mine),
    canRelease: open && s.acceptedBy !== null && (s.acceptedBy.id === me.userId || lead),
    canConfirm: open && s.kind === 'emergency' && lead,
  };
}

/** Названия работ для сигналов о чужих задачах: в заголовке задачи бывает введённый текст. */
const briefFor = (db: PoolClient, me: Principal, rows: repo.ListedSignal[]) =>
  briefTitles(db, rows.filter((s) => !sees(me, s)).flatMap((s) => s.taskId ?? []));

async function presentAll(db: PoolClient, me: Principal, rows: repo.ListedSignal[]) {
  const brief = await briefFor(db, me, rows);
  const works = await worksFor(db, rows);
  return rows.map((s) => present(me, s, brief, works(s, (w) => sees(me, w))));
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
  return { items: await presentAll(db, me, rows) };
}

/** Сигналы этих аварий — после того, как опасности объединили или разделили. */
export async function ofAlarms(db: PoolClient, me: Principal, subjects: string[]) {
  const rows = await repo.emergenciesOf(db, subjects);
  return { items: await presentAll(db, me, rows) };
}

export async function one(db: PoolClient, me: Principal, id: string) {
  const s = await repo.getSignal(db, id);
  if (!s) throw notFound();
  return (await presentAll(db, me, [s]))[0]!;
}
