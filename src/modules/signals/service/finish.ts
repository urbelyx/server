// Аварию заканчивает человек: устранена или не авария. Опасностей может быть несколько — каждая отдельно.
import type { PoolClient } from 'pg';
import { badRequest, conflict, HttpError } from '../../../http/errors.ts';
import { HAZARD_ORDER, type HazardKind } from '../../hazard/index.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { dangersByTask, listedDangers, setHazard, type DangerKind } from '../../tasks/index.ts';
import { endSignal, type SignalRow } from '../repo/signals.ts';
import { clearEmergency } from '../repo/triage.ts';
import { lastAt } from './dangers.ts';
import { log } from './engine.ts';

/** Что человек видел на карточке сигнала, когда решал закончить аварию. */
export interface EmergencyEnd {
  dangerAt: string | null;
  /** Какие опасности закончились; не указано — единственная. */
  kinds?: DangerKind[];
}

type How = 'resolved' | 'dismissed';

const stale = () => conflict('Пока вы смотрели сигнал, опасности в нём изменились. Обновите карточку и решите ещё раз', 'new_danger');

/** Какие опасности заканчиваются. Карточка устарела — отказ: решение было о прежних. */
async function chosen(db: PoolClient, subjectId: string, end: EmergencyEnd): Promise<{ ended: DangerKind[]; final: boolean }> {
  // Договор требует dangerAt; без него нельзя понять, что человек видел.
  if (end?.dangerAt === undefined) throw badRequest('Не указано, какую опасность вы видели на карточке (dangerAt)');
  const listed = await listedDangers(db, subjectId);
  const now = listed.map((d) => d.kind);
  const seen = end.dangerAt === null ? null : new Date(end.dangerAt).toISOString();
  if (lastAt(listed) !== seen || end.kinds?.some((k) => !now.includes(k))) throw stale();
  if (!end.kinds && now.length > 1) throw new HttpError(400, 'choose_dangers', 'В сигнале несколько опасностей. Отметьте, какие из них закончились');
  const ended = end.kinds ?? now;
  return { ended, final: now.every((k) => ended.includes(k)) };
}

const isHazard = (k: DangerKind): k is HazardKind => k !== 'requests';

/** Закончилась часть опасностей: заявки, где названы оставшиеся, держат сигнал дальше. */
async function endPart(db: PoolClient, tasks: Map<string, DangerKind[]>, ended: DangerKind[], how: How): Promise<void> {
  for (const [id, open] of tasks) {
    const left = open.filter((k) => !ended.includes(k)).filter(isHazard);
    const touched = left.length < open.filter(isHazard).length;
    // «Много обращений — не авария»: заявки без признака опасности выходят из группы и идут обычным порядком.
    const plain = open.every((k) => k === 'requests') && ended.includes('requests');
    if (touched || plain) await setHazard(db, id, HAZARD_ORDER.find((k) => left.includes(k)) ?? null, how === 'dismissed' && !left.length);
  }
}

/**
 * Закончить опасности сигнала. Сигнал и задачи уже заняты вызывающим, поэтому новое упоминание либо уже видно здесь,
 * либо придёт после решения и откроет новый сигнал. В журнале каждой заявки — кто и что закончил (dangersEnded).
 */
export async function finish(db: PoolClient, me: Principal, s: SignalRow, taskIds: string[], how: How, end: EmergencyEnd): Promise<void> {
  const { ended, final } = await chosen(db, s.subjectId, end);
  const byTask = await dangersByTask(db, taskIds);
  for (const [id, open] of byTask) {
    const mine = open.filter((k) => final || ended.includes(k));
    if (id === s.taskId || !mine.length) continue;
    await record(db, {
      orgId: me.orgId, actorId: me.userId, action: `tasks.${final ? 'emergency' : 'danger'}_${how}`, objectType: 'task', objectId: id,
      details: { signalId: s.id, dangersEnded: mine },
    });
  }
  const main = (byTask.get(s.taskId ?? '') ?? []).filter((k) => final || ended.includes(k));
  await log(db, me.orgId, me.userId, s, `${final ? 'emergency' : 'danger'}_${how}`, { tasks: taskIds.length, ended, dangersEnded: main });
  if (!final) return endPart(db, byTask, ended, how);
  if (how === 'dismissed') await clearEmergency(db, taskIds);
  await endSignal(db, s.id, how);
}
