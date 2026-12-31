// Одна это опасность или несколько, решает человек. Объединённая хранит, с чем её объединили и почему; у разделённой прежние
// обращения остаются с отметкой, когда и почему они ушли. Поэтому ошибку исправляют обратным действием, а история цела.
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { badRequest, conflict, forbidden, notFound } from '../../../http/errors.ts';
import { mergeInto, placedOf, separate, touch, type DangerCode, type PlacedDanger } from '../../dangers/index.ts';
import type { HazardKind } from '../../hazard/index.ts';
import { record, type JournalAction } from '../../journal/index.ts';
import { allowsService, type Principal } from '../../rights/index.ts';
import { dangerOf, markLeft } from '../../tasks/index.ts';
import * as alarms from '../repo/alarms.ts';
import { lockDangers } from '../repo/dangers.ts';
import { continueEmergency } from '../repo/groups.ts';
import { insertSignal, lockEmergencies, type SignalRow } from '../repo/signals.ts';
import { groupTasks } from '../repo/triage.ts';
import { stale, versionOf } from './version.ts';
import { ofAlarms } from './view.ts';

export interface DangerMerge {
  /** Опасность, которая остаётся. */
  into: string;
  /** Что человек видел на карточке: состав этой опасности и той, что остаётся. */
  version: string;
  intoVersion: string;
  reason: string;
}

export interface DangerSplit {
  /** Обращения о другой опасности. */
  reports: string[];
  /** Состав опасности на карточке, по которой решали. */
  version: string;
  reason: string;
}

interface Side {
  id: string;
  kind: DangerCode;
  /** Авария, которую она держит. */
  subject: string;
  signal: SignalRow | null;
  /** Все обращения о ней, и отменённых заявок тоже. */
  reports: PlacedDanger[];
}

async function ensureOpen(db: PoolClient, me: Principal, id: string, open: Map<string, string>): Promise<void> {
  const services = await alarms.servicesOfDanger(db, id);
  if (!services.some((s) => allowsService(me, 'tasks.view', s))) throw notFound();
  if (!open.has(id)) throw conflict('Эта опасность уже закончилась. Обновите карточку', 'danger_ended');
}

/**
 * Опасности и их аварии — под блокировкой: сигналы, потом заявки, как у любого решения об аварии. Право назначать нужно в службе каждой
 * заявки каждой из этих аварий: решение меняет их все.
 */
async function hold(db: PoolClient, me: Principal, seen: Map<string, string>): Promise<Side[]> {
  const ids = [...seen.keys()];
  const before = await alarms.subjectsOf(db, ids);
  for (const id of ids) await ensureOpen(db, me, id, before);
  const subjects = [...new Set(before.values())].sort();
  const signals = await lockEmergencies(db, subjects);
  for (const subject of subjects) {
    const tasks = await groupTasks(db, subject);
    if (tasks.some((t) => !allowsService(me, 'tasks.assign', t.serviceId))) throw forbidden();
  }
  // Пока ждали, опасность могли закончить, а заявку увести в другую аварию.
  const now = await alarms.subjectsOf(db, ids);
  if (ids.some((id) => now.get(id) !== before.get(id))) throw stale();
  // Решение было о том, что человек видел: обращение, которое добавилось или ушло с тех пор, он не оценивал.
  for (const subject of subjects) for (const d of await lockDangers(db, subject)) if (seen.has(d.id) && seen.get(d.id) !== versionOf(d)) throw stale();
  const sides: Side[] = [];
  for (const id of ids) {
    const [subject, reports] = [before.get(id)!, await placedOf(db, { dangerId: id })];
    sides.push({ id, kind: reports[0]!.kind, subject, signal: signals.find((s) => s.subjectId === subject) ?? null, reports });
  }
  return sides;
}

/** В журнал каждой заявки, которой это касается: кто, когда и с какими опасностями. Причина — в записи самой опасности. */
async function note(db: PoolClient, me: Principal, action: JournalAction, reports: PlacedDanger[], details: Record<string, unknown>): Promise<void> {
  for (const id of new Set(reports.filter((r) => r.live).map((r) => r.taskId))) {
    await record(db, { orgId: me.orgId, actorId: me.userId, action, objectType: 'task', objectId: id, details });
  }
}

function ensureSame(from: Side, to: Side): void {
  if (from.kind === 'requests' || to.kind === 'requests') throw conflict('Общий счёт обращений объединить нельзя: выберите опасность, которую назвали в заявке', 'other_kind');
  if (from.kind !== to.kind && from.kind !== 'reported') throw conflict('Это опасности разного вида: каждую снимают отдельно', 'other_kind');
  const houses = new Set([...from.reports, ...to.reports].filter((r) => r.live).flatMap((r) => r.houseId ?? []));
  if (houses.size > 1) throw conflict('Это опасности в разных домах: у каждого дома своя авария', 'other_house');
}

/** Заявки обеих аварий — в одной. Её дальше ведёт сигнал той, с чьей опасностью объединили; прежний закончит проверка причин. */
async function joinAlarms(db: PoolClient, me: Principal, from: Side, to: Side): Promise<void> {
  const rest = (await placedOf(db, { subject: from.subject })).filter((d) => d.id !== from.id);
  await alarms.moveTasks(db, from.subject, to.subject);
  await continueEmergency(db, [from.subject], to.subject);
  if (!to.signal?.acceptedBy) return;
  // Принявший знает только то, что было в его сигнале. На остальное из второй аварии никто не отозвался — об этом зовём всех.
  if (!from.signal?.acceptedBy) await touch(db, [...new Set(rest.map((d) => d.id))], 'alert');
  if (to.signal.acceptedBy !== me.userId) await touch(db, [to.id], 'repeat', false);
}

/** Это одна и та же опасность: дальше её ведёт запись into, вместе со всеми обращениями. */
export async function mergeDangers(db: PoolClient, me: Principal, id: string, { into, version, intoVersion, reason }: DangerMerge) {
  if (id === into) throw badRequest('Опасность нельзя объединить саму с собой');
  if (!reason?.trim()) throw badRequest('Укажите, почему это одна и та же опасность');
  const [from, to] = await hold(db, me, new Map([[id, version], [into, intoVersion]])) as [Side, Side];
  ensureSame(from, to);
  if (from.subject !== to.subject) await joinAlarms(db, me, from, to);
  await mergeInto(db, id, into, me.userId, reason);
  // «Сообщили об опасности» оказалось, например, газом: точный вид теперь и в пометке на заявке, и в её журнале.
  await markLeft(db, [...new Set(from.reports.filter((r) => r.live).map((r) => r.taskId))], false);
  const details = { dangerIds: [id, into], signalId: to.signal?.id ?? null };
  const named = from.kind === to.kind ? null : dangerOf([{ id: into, kind: to.kind as HazardKind, alert: false }]);
  await note(db, me, 'tasks.dangers_merged', from.reports, { ...named, ...details });
  await note(db, me, 'tasks.dangers_merged', to.reports.filter((r) => !from.reports.some((f) => f.taskId === r.taskId)), details);
  return ofAlarms(db, me, [to.subject]);
}

/** Заявки, которые говорят только об опасности fresh и о том, что с ней связано. С прежней (id) у них есть общее — авария у них одна. */
function ownAlarm(rows: PlacedDanger[], fresh: string, id: string): string[] | null {
  const named = rows.filter((r) => r.kind !== 'requests');
  const [tasks, dangers] = [new Set<string>(), new Set([fresh])];
  for (let size = -1; size !== tasks.size;) {
    size = tasks.size;
    for (const r of named) if (dangers.has(r.id)) tasks.add(r.taskId);
    for (const r of named) if (tasks.has(r.taskId)) dangers.add(r.id);
  }
  return dangers.has(id) ? null : [...tasks];
}

/** Среди обращений есть другая опасность. О ней зовут всех, как о новой: до сих пор её считали частью прежней. */
export async function splitDanger(db: PoolClient, me: Principal, id: string, { reports, version, reason }: DangerSplit) {
  if (!reason?.trim()) throw badRequest('Укажите, почему это другая опасность');
  const [side] = await hold(db, me, new Map([[id, version]])) as [Side];
  if (side.kind === 'requests') throw conflict('Общий счёт обращений не разделяют: назовите опасность в самой заявке', 'other_kind');
  const gone = side.reports.filter((r) => reports.includes(r.reportId));
  const left = side.reports.filter((r) => !reports.includes(r.reportId));
  if (gone.length !== new Set(reports).size) throw stale();
  if (!left.length) throw badRequest('Выберите не все обращения: у прежней опасности должно остаться хотя бы одно');
  if (!gone.some((r) => r.live) || !left.some((r) => r.live)) {
    throw conflict('По одной из опасностей остались бы только закрытые заявки. Создайте о ней новую: на неё уйдёт свой сигнал', 'task_closed');
  }
  const fresh = (await separate(db, id, reports, 'alert', reason))!;
  const own = ownAlarm(await placedOf(db, { subject: side.subject }), fresh, id);
  let group = side.subject;
  if (own) {
    group = randomUUID();
    await alarms.regroup(db, own, group);
    await alarms.recount(db, side.subject);
    const first = gone.find((r) => r.live)!;
    await insertSignal(db, { orgId: me.orgId, kind: 'emergency', taskId: first.taskId, subjectId: group, serviceId: first.serviceId });
    if (side.signal?.acceptedBy && side.signal.acceptedBy !== me.userId) await touch(db, [id], 'repeat', false);
  }
  await note(db, me, 'tasks.danger_split', side.reports, { dangerIds: [id, fresh], reportIds: reports, signalId: side.signal?.id ?? null });
  return ofAlarms(db, me, [...new Set([side.subject, group])]);
}
