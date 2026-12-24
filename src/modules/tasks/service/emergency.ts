import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { moveEmergency } from '../../signals/index.ts';
import { ABOUT_PEOPLE, dangersByTask, type DangerKind } from '../repo/dangers.ts';
import { dissolveGroup, groupSize, houseRequests, joinConfirmed, lockHouse, markEmergency, raiseReports, type HouseRequest } from '../repo/emergency.ts';
import { closeDispatch } from './dispatch.ts';

async function recordJoined(db: PoolClient, orgId: string, actorId: string | null, id: string, group: string): Promise<void> {
  await record(db, { orgId, actorId, action: 'tasks.emergency_joined', objectType: 'task', objectId: id, details: { group } });
}

/** Задаче указали вид работ: возможно, она о подтверждённой аварии этого дома. Дом уже занят вызывающим. */
export async function joinAfterClassify(db: PoolClient, orgId: string, actorId: string | null, id: string, houseId: string): Promise<void> {
  const group = await joinConfirmed(db, id, houseId);
  if (group) await recordJoined(db, orgId, actorId, id, group);
}

/**
 * Обращения дома, которые вместе с новым (id) могут быть одной аварией. Подтверждённая живёт своей жизнью: обращение о другой поломке к ней
 * не добавляется и ею не заслоняется. Принявший сигнал знает только то, что в нём названо, и ему достаётся лишь ещё одно такое же обращение;
 * новая опасность и беда с людьми идут отдельно, своим сигналом для всех.
 */
async function together(db: PoolClient, found: HouseRequest[], id: string): Promise<HouseRequest[]> {
  const list = found.filter((x) => !x.confirmed);
  const [heard, free] = [list.filter((x) => x.heard), list.filter((x) => !x.heard)];
  const me = list.find((x) => x.id === id);
  if (!heard.length || !me) return free;
  const named = await dangersByTask(db, list.map((x) => x.id));
  const dangers = (x: HouseRequest): DangerKind[] => {
    const own = (named.get(x.id) ?? []).filter((k) => k !== 'requests');
    return own.length ? own : ['requests'];
  };
  for (const subject of new Set((me.heard ? [me] : heard).map((x) => x.subject))) {
    const led = heard.filter((x) => x.subject === subject);
    const known = led.flatMap(dangers);
    const same = (x: HouseRequest) => dangers(x).every((k) => known.includes(k) && !(ABOUT_PEOPLE as DangerKind[]).includes(k));
    if (me.heard || same(me)) return [...led, ...free.filter((x) => x.group === null && same(x))];
  }
  return free;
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
  t: { id: string; houseId: string; receivedAt: string },
): Promise<void> {
  const cfg = await getOrgSettings(db);
  const at = Date.parse(t.receivedAt);
  const span = cfg.emergencyWindowMinutes * 60_000;
  await lockHouse(db, t.houseId);
  const joined = await joinConfirmed(db, t.id, t.houseId);
  if (joined) return recordJoined(db, orgId, actorId, t.id, joined);
  const found = await houseRequests(db, t.houseId, new Date(at - span).toISOString(), new Date(at + span).toISOString());
  const list = await together(db, found, t.id);
  // Задача из домового чата — это сразу несколько жителей (reports), остальные считаются за одно обращение.
  const count = list.reduce((n, x) => n + x.reports, 0);
  if (count < cfg.emergencyThreshold) return;
  const existing = list.map((x) => x.group).find((g) => g !== null) ?? null;
  const group = await markEmergency(db, list.map((x) => x.id), existing);
  if (!group) return;
  await moveEmergency(db, list.map((x) => x.subject).filter((s): s is string => s !== null && s !== group), group);
  // Авария идёт своим порядком: предложения отзываются, заявка остаётся в очереди службы.
  // Кто уже был в группе, у тех подбор закрыт: иначе пачка звонков одного дома обходила бы весь дом на каждом звонке.
  for (const x of list) if (x.group === null) await closeDispatch(db, orgId, actorId, x.id, 'emergency');
  const details = { group, count, houseId: t.houseId };
  // Сигнал — по открытой задаче: само обращение могло прийти уже закрытым, а о закрытых уведомления не идут.
  const open = list.filter((x) => x.open);
  const about = open.find((x) => x.id === t.id) ?? open.at(-1);
  await record(db, { orgId, actorId, action: 'tasks.possible_emergency', objectType: 'task', objectId: about?.id ?? t.id, details });
}

/** По задаче из домового чата написали ещё жители: пересчитать «возможную аварию». Дом блокируется первым, как у новых обращений. */
export async function moreReports(db: PoolClient, orgId: string, t: { id: string; houseId: string }, reports: number): Promise<void> {
  await lockHouse(db, t.houseId);
  const row = await raiseReports(db, t.id, reports);
  if (row && !row.group) await checkEmergency(db, orgId, null, { id: t.id, houseId: row.houseId, receivedAt: new Date(row.receivedAt).toISOString() });
}

/**
 * Перед переразбором: занять проверку аварии по всем домам сразу и по порядку. Иначе новый звонок по дому,
 * идущий одновременно, добавит задачу в группу, которую переразбор по устаревшему счёту снимет.
 */
export async function lockHousesForRecheck(db: PoolClient, houseIds: (string | null)[]): Promise<void> {
  const ids = [...new Set(houseIds.filter((h): h is string => h !== null))].sort();
  for (const h of ids) await lockHouse(db, h);
}

/** Группы, из которых ушли задачи (стали тихими): если считаемых осталось меньше порога — группа снимается, а тревога об опасности идёт дальше. */
export async function recheckEmergencyGroups(db: PoolClient, groups: string[]): Promise<void> {
  const cfg = await getOrgSettings(db);
  for (const g of new Set(groups)) {
    if ((await groupSize(db, g)) >= cfg.emergencyThreshold) continue;
    const [first] = await dissolveGroup(db, g);
    if (first) await moveEmergency(db, [g], first);
  }
}
