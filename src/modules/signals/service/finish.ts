// Аварию заканчивает человек: устранена или не авария. Опасностей может быть несколько — каждая отдельно и с основанием.
import type { PoolClient } from 'pg';
import { badRequest, HttpError } from '../../../http/errors.ts';
import { endDangers, formerKinds } from '../../dangers/index.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { markLeft, openFormerly, openKinds } from '../../tasks/index.ts';
import { lockDangers, type HeldDanger } from '../repo/dangers.ts';
import { endSignal, type SignalRow } from '../repo/signals.ts';
import { clearEmergency } from '../repo/triage.ts';
import { log } from './engine.ts';
import { stale, versionOfAll } from './version.ts';

/** Что человек видел на карточке сигнала, когда решал закончить аварию. */
export interface EmergencyEnd {
  /** Состав опасностей на этой карточке (Signal.dangersVersion). */
  dangersVersion: string | null;
  /** Номера опасностей, которые закончились; не указано — единственная. */
  dangers?: string[];
  /** На каком основании: кто и что проверил. */
  basis: string;
}

type How = 'resolved' | 'dismissed';

/** Какие опасности заканчиваются. Карточка устарела — отказ: решение было о прежних. */
async function chosen(db: PoolClient, subjectId: string, end: EmergencyEnd): Promise<{ ended: HeldDanger[]; left: HeldDanger[] }> {
  // Договор требует dangersVersion; без него нельзя понять, что человек видел.
  if (end?.dangersVersion === undefined) throw badRequest('Не указано, какие опасности вы видели на карточке (dangersVersion)');
  if (!end.basis?.trim()) throw badRequest('Укажите основание: кто и что проверил');
  const open = await lockDangers(db, subjectId);
  if (versionOfAll(open) !== end.dangersVersion || end.dangers?.some((id) => !open.some((d) => d.id === id))) throw stale();
  if (!end.dangers && open.length > 1) throw new HttpError(400, 'choose_dangers', 'В сигнале несколько опасностей. Отметьте, какие из них закончились');
  const over = (d: HeldDanger) => !end.dangers || end.dangers.includes(d.id);
  return { ended: open.filter(over), left: open.filter((d) => !over(d)) };
}

interface Ended extends Record<string, unknown> {
  dangersEnded: string[];
  dangerIds: string[];
}

/**
 * Что записать в журнал каждой заявки: номера её законченных опасностей, а в dangersEnded — прежними словами всё, что предыдущая версия
 * ядра сочла бы незаконченным, хотя в записях этого уже нет. Закончили одну утечку из двух — газ для неё остаётся.
 */
async function endedByTask(db: PoolClient, taskIds: string[], ended: HeldDanger[], left: HeldDanger[]): Promise<Map<string, Ended>> {
  const list = new Map<string, Ended>();
  const count = (some: HeldDanger[]) => some.some((d) => d.kind === 'requests');
  for (const [id, was] of await openFormerly(db, taskIds)) {
    const still: string[] = [...formerKinds(await openKinds(db, id)), ...(count(left) ? ['requests'] : [])];
    const dangerIds = ended.filter((d) => d.reports.some((r) => r.taskId === id)).map((d) => d.id);
    const dangersEnded = was.filter((k) => !still.includes(k));
    if (dangerIds.length || (dangersEnded.length && (!left.length || count(ended)))) list.set(id, { dangersEnded, dangerIds });
  }
  return list;
}

/**
 * Закончить опасности сигнала. Сигнал и задачи уже заняты вызывающим, поэтому новое упоминание либо уже видно здесь,
 * либо придёт после решения и откроет новый сигнал. В журнале каждой заявки — кто и что закончил (dangersEnded).
 */
export async function finish(db: PoolClient, me: Principal, s: SignalRow, taskIds: string[], how: How, end: EmergencyEnd): Promise<void> {
  const { ended, left } = await chosen(db, s.subjectId, end);
  await endDangers(db, ended.map((d) => d.id), { how, by: me.userId, basis: end.basis });
  const byTask = await endedByTask(db, taskIds, ended, left);
  const action = `${left.length ? 'danger' : 'emergency'}_${how}` as const;
  for (const [id, details] of byTask) {
    if (id === s.taskId) continue;
    await record(db, { orgId: me.orgId, actorId: me.userId, action: `tasks.${action}`, objectType: 'task', objectId: id, details: { signalId: s.id, ...details } });
  }
  const main = byTask.get(s.taskId ?? '') ?? { dangersEnded: [], dangerIds: [] };
  await log(db, me.orgId, me.userId, s, action, { tasks: taskIds.length, ended: ended.map((d) => d.kind), ...main });
  // Закончилась часть опасностей: заявки, где названы оставшиеся, держат сигнал дальше. «Не авария» выводит из группы те, где ничего не осталось.
  if (left.length) return markLeft(db, taskIds.filter((id) => ended.some((d) => d.reports.some((r) => r.taskId === id))), how === 'dismissed');
  if (how === 'dismissed') await clearEmergency(db, taskIds);
  await endSignal(db, s.id, how);
}
