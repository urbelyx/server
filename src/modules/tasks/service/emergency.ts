import type { PoolClient } from 'pg';
import { countRequests, hush, knownThere, moreRequests, noRequests, openOf, placedOf } from '../../dangers/index.ts';
import { record } from '../../journal/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { moveEmergency } from '../../signals/index.ts';
import {
  dissolveGroup, groupSize, holdConfirmed, holdHouseSignals, houseRequests, joinConfirmed, joinSubject, lockHouse, markEmergency, raiseReports, type HouseRequest,
} from '../repo/emergency.ts';
import { closeDispatch } from './dispatch.ts';
import { isPast } from './past.ts';
import { dropWaits } from './wait-end.ts';

/**
 * Всё, что в обращении названо, уже ведёт авария этого дома: тот же вид и точно то же место. Обращение присоединяется к ней: о повторе
 * узнает только принявший, а если стало хуже — снова все. Место не названо или другое — авария своя, со своим сигналом для всех.
 */
async function joinKnown(db: PoolClient, t: AtHouse, signals: Awaited<ReturnType<typeof holdHouseSignals>>): Promise<string | null> {
  const held = (await placedOf(db, { houseId: t.houseId })).filter((d) => d.kind !== 'requests');
  const mine = held.filter((d) => d.taskId === t.id);
  if (!mine.length) return null;
  const others = held.filter((d) => d.taskId !== t.id && d.open);
  const subject = [...new Set(others.map((d) => d.subject))].find((s) => knownThere(mine, others.filter((d) => d.subject === s)));
  if (!subject || !(await joinSubject(db, t.id, subject))) return null;
  const signal = signals.find((s) => s.subject === subject);
  if (!t.worse) await hush(db, mine.map((d) => d.id), signal?.accepted && !signal.confirmed ? 'repeat' : null);
  return subject;
}

export interface AtHouse {
  id: string;
  houseId: string;
  /** По словам обращения стало хуже. */
  worse?: boolean;
}

export interface NewAtHouse extends AtHouse {
  receivedAt: string;
  /** Обращение из прошлого (история внешней системы): людей не зовёт, остаётся только пометка. Не указано — по времени обращения. */
  past?: boolean;
}

/** Обращение может быть об аварии дома, о которой уже знают. Дом уже занят вызывающим. */
async function joinExisting(db: PoolClient, orgId: string, actorId: string | null, t: AtHouse): Promise<boolean> {
  const signals = await holdHouseSignals(db, t.id, t.houseId);
  const group = (await joinKnown(db, t, signals)) ?? (await joinConfirmed(db, t.id, t.houseId));
  if (!group) return false;
  await dropWaits(db, orgId, [t.id]);
  await countRequests(db, orgId, group, [t.id], null);
  await record(db, { orgId, actorId, action: 'tasks.emergency_joined', objectType: 'task', objectId: t.id, details: { group } });
  return true;
}

/**
 * Вторая заявка того же обращения. Обращением она не считается, поэтому «возможную аварию» не создаёт. Названа та же опасность, что уже
 * ведёт авария первой заявки, — входит в неё и никого второй раз не зовёт; стало хуже или опасность новая — зовут, как обычно.
 */
export async function joinPart(
  db: PoolClient, orgId: string, actorId: string | null, t: { id: string; houseId: string | null; worse: boolean }, first: { taskId: string; subject: string },
): Promise<void> {
  const mine = await openOf(db, t.id);
  const known = new Set((await openOf(db, first.taskId)).map((d) => d.kind));
  if (mine.length && mine.every((d) => known.has(d.kind)) && (await joinSubject(db, t.id, first.subject))) {
    if (!t.worse) await hush(db, mine.map((d) => d.id), null);
    await record(db, { orgId, actorId, action: 'tasks.emergency_joined', objectType: 'task', objectId: t.id, details: { group: first.subject } });
  } else if (t.houseId) await joinExisting(db, orgId, actorId, { ...t, houseId: t.houseId });
}

/** Задаче указали вид работ или назвали в ней опасность: возможно, она об уже известной аварии этого дома. Дом уже занят вызывающим. */
export async function joinAfterClassify(db: PoolClient, by: { orgId: string; userId: string | null }, t: AtHouse): Promise<void> {
  await joinExisting(db, by.orgId, by.userId, t);
}

/**
 * Обращения дома, которые вместе с новым (id) могут быть одной аварией. Подтверждённая живёт своей жизнью: обращение о другой поломке к ней
 * не добавляется и ею не заслоняется. Принявший сигнал знает только то, что в нём названо, и ему достаётся лишь счёт обращений, если он
 * уже идёт; названная опасность — отдельно, своим сигналом для всех.
 */
function together(found: HouseRequest[], id: string): HouseRequest[] {
  const list = found.filter((x) => !x.confirmed);
  const free = list.filter((x) => !x.heard);
  const me = list.find((x) => x.id === id);
  const lead = me?.heard ? me : me && !me.named ? list.find((x) => x.heard && x.counted) : undefined;
  if (!lead) return free;
  const led = list.filter((x) => x.heard && x.subject === lead.subject);
  return led.some((x) => x.counted) ? [...led, ...free.filter((x) => x.group === null && !x.named)] : led;
}

/**
 * После новой задачи по дому: если обращений по этому дому в окне времени набралось не меньше порога
 * (настройки организации), все они помечаются одной группой «возможная авария» и поднимаются срочно.
 * Окно берётся по обе стороны от времени обращения — обращения могут приходить не по порядку.
 */
export async function checkEmergency(
  db: PoolClient,
  orgId: string,
  actorId: string | null,
  t: NewAtHouse,
): Promise<void> {
  const cfg = await getOrgSettings(db);
  const at = Date.parse(t.receivedAt);
  const span = cfg.emergencyWindowMinutes * 60_000;
  await lockHouse(db, t.houseId);
  if (await joinExisting(db, orgId, actorId, t)) return;
  const found = await houseRequests(db, t.houseId, new Date(at - span).toISOString(), new Date(at + span).toISOString());
  const list = together(found, t.id);
  // Задача из домового чата — это сразу несколько жителей (reports), остальные считаются за одно обращение.
  const count = list.reduce((n, x) => n + x.reports, 0);
  if (count < cfg.emergencyThreshold) return;
  const existing = list.map((x) => x.group).find((g) => g !== null) ?? null;
  const group = await markEmergency(db, list.map((x) => x.id), existing);
  if (!group) return;
  await dropWaits(db, orgId, list.map((x) => x.id));
  await moveEmergency(db, list.map((x) => x.subject).filter((s): s is string => s !== null && s !== group), group);
  const dangerId = t.past ?? isPast(t.receivedAt) ? null : await countRequests(db, orgId, group, list.filter((x) => !x.counted).map((x) => x.id), 'repeat');
  // Авария идёт своим порядком: предложения отзываются, заявка остаётся в очереди службы.
  // Кто уже был в группе, у тех подбор закрыт: иначе пачка звонков одного дома обходила бы весь дом на каждом звонке.
  for (const x of list) if (x.group === null) await closeDispatch(db, orgId, actorId, x.id, 'emergency');
  const details = { group, count, houseId: t.houseId, dangerIds: dangerId ? [dangerId] : [] };
  // Сигнал — по открытой задаче: само обращение могло прийти уже закрытым, а о закрытых уведомления не идут.
  const open = list.filter((x) => x.open);
  const about = open.find((x) => x.id === t.id) ?? open.at(-1);
  await record(db, { orgId, actorId, action: 'tasks.possible_emergency', objectType: 'task', objectId: about?.id ?? t.id, details });
}

/** По задаче из домового чата написали ещё жители: пересчитать «возможную аварию». Дом блокируется первым, как у новых обращений. */
export async function moreReports(db: PoolClient, orgId: string, t: { id: string; houseId: string }, reports: number): Promise<void> {
  await lockHouse(db, t.houseId);
  const row = await raiseReports(db, t.id, reports);
  if (!row) return;
  if (row.group) return moreRequests(db, row.group);
  await checkEmergency(db, orgId, null, { id: t.id, houseId: row.houseId, receivedAt: new Date(row.receivedAt).toISOString(), past: false });
}

/**
 * Перед переразбором: занять проверку аварии по всем домам сразу и по порядку. Иначе новый звонок по дому,
 * идущий одновременно, добавит задачу в группу, которую переразбор по устаревшему счёту снимет.
 */
export async function lockHousesForRecheck(db: PoolClient, houseIds: (string | null)[]): Promise<void> {
  const ids = [...new Set(houseIds.filter((h): h is string => h !== null))].sort();
  for (const h of ids) await lockHouse(db, h);
}

/**
 * Группы, из которых ушли задачи (стали тихими): считаемых осталось меньше порога — догадка ядра «возможная авария» снимается, а названные
 * опасности ведутся дальше тем же сигналом. Аварию, которую подтвердил человек, снимает только человек.
 */
export async function recheckEmergencyGroups(db: PoolClient, groups: string[]): Promise<void> {
  const cfg = await getOrgSettings(db);
  for (const g of new Set(groups)) {
    if ((await groupSize(db, g)) >= cfg.emergencyThreshold || (await holdConfirmed(db, g))) continue;
    await noRequests(db, g, 'Обращений по дому осталось меньше, чем нужно для «возможной аварии»');
    const [first, ...rest] = await dissolveGroup(db, g);
    if (first && !rest.length) await moveEmergency(db, [g], first);
  }
}
