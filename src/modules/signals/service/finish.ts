// Аварию заканчивает человек: устранена или не авария. Опасностей может быть несколько — каждая отдельно и с основанием.
import type { PoolClient } from 'pg';
import { badRequest, conflict, HttpError } from '../../../http/errors.ts';
import { endDangers, formerKinds } from '../../dangers/index.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { markLeft, openFormerly, openKinds } from '../../tasks/index.ts';
import { lockDangers, type OpenLine } from '../repo/dangers.ts';
import { endSignal, type SignalRow } from '../repo/signals.ts';
import { clearEmergency } from '../repo/triage.ts';
import { lastAt } from './dangers.ts';
import { log } from './engine.ts';

/** Что человек видел на карточке сигнала, когда решал закончить аварию. */
export interface EmergencyEnd {
  dangerAt: string | null;
  /** Номера опасностей, которые закончились; не указано — единственная. */
  dangers?: string[];
  /** На каком основании: кто и что проверил. */
  basis: string;
}

type How = 'resolved' | 'dismissed';

const stale = () => conflict('Пока вы смотрели сигнал, опасности в нём изменились. Обновите карточку и решите ещё раз', 'new_danger');

/** Какие опасности заканчиваются. Карточка устарела — отказ: решение было о прежних. */
async function chosen(db: PoolClient, subjectId: string, end: EmergencyEnd): Promise<{ ended: OpenLine[]; left: OpenLine[] }> {
  // Договор требует dangerAt; без него нельзя понять, что человек видел.
  if (end?.dangerAt === undefined) throw badRequest('Не указано, какую опасность вы видели на карточке (dangerAt)');
  if (!end.basis?.trim()) throw badRequest('Укажите основание: кто и что проверил');
  const open = await lockDangers(db, subjectId);
  const seen = end.dangerAt === null ? null : new Date(end.dangerAt).toISOString();
  if (lastAt(open) !== seen || end.dangers?.some((id) => !open.some((d) => d.id === id))) throw stale();
  if (!end.dangers && open.length > 1) throw new HttpError(400, 'choose_dangers', 'В сигнале несколько опасностей. Отметьте, какие из них закончились');
  const over = (d: OpenLine) => !end.dangers || end.dangers.includes(d.id);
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
async function endedByTask(db: PoolClient, taskIds: string[], ended: OpenLine[], left: OpenLine[]): Promise<Map<string, Ended>> {
  const list = new Map<string, Ended>();
  const count = (some: OpenLine[]) => some.some((d) => d.kind === 'requests');
  for (const [id, was] of await openFormerly(db, taskIds)) {
    const still: string[] = [...formerKinds(await openKinds(db, id)), ...(count(left) ? ['requests'] : [])];
    const dangerIds = ended.filter((d) => d.taskIds.includes(id)).map((d) => d.id);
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
  const action = `${left.length ? 'danger' : 'emergency'}_${how}`;
  for (const [id, details] of byTask) {
    if (id === s.taskId) continue;
    await record(db, { orgId: me.orgId, actorId: me.userId, action: `tasks.${action}`, objectType: 'task', objectId: id, details: { signalId: s.id, ...details } });
  }
  const main = byTask.get(s.taskId ?? '') ?? { dangersEnded: [], dangerIds: [] };
  await log(db, me.orgId, me.userId, s, action, { tasks: taskIds.length, ended: ended.map((d) => d.kind), ...main });
  // Закончилась часть опасностей: заявки, где названы оставшиеся, держат сигнал дальше. «Не авария» выводит из группы те, где ничего не осталось.
  if (left.length) return markLeft(db, taskIds.filter((id) => ended.some((d) => d.taskIds.includes(id))), how === 'dismissed');
  if (how === 'dismissed') await clearEmergency(db, taskIds);
  await endSignal(db, s.id, how);
}
