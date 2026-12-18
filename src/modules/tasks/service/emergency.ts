import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { dissolveGroup, groupSize, houseRequests, lockHouse, markEmergency } from '../repo/emergency.ts';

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
  const list = await houseRequests(db, t.houseId, new Date(at - span).toISOString(), new Date(at + span).toISOString());
  if (list.length < cfg.emergencyThreshold) return;
  const existing = list.map((x) => x.group).find((g) => g !== null) ?? null;
  const group = await markEmergency(db, list.map((x) => x.id), existing);
  if (!group) return;
  const details = { group, count: list.length, houseId: t.houseId };
  await record(db, { orgId, actorId, action: 'tasks.possible_emergency', objectType: 'task', objectId: t.id, details });
}

/**
 * Перед переразбором: занять проверку аварии по всем домам сразу и по порядку. Иначе новый звонок по дому,
 * идущий одновременно, добавит задачу в группу, которую переразбор по устаревшему счёту снимет.
 */
export async function lockHousesForRecheck(db: PoolClient, houseIds: (string | null)[]): Promise<void> {
  const ids = [...new Set(houseIds.filter((h): h is string => h !== null))].sort();
  for (const h of ids) await lockHouse(db, h);
}

/** Группы, из которых ушли задачи (стали тихими): если считаемых осталось меньше порога — группа снимается. */
export async function recheckEmergencyGroups(db: PoolClient, groups: string[]): Promise<void> {
  const cfg = await getOrgSettings(db);
  for (const g of new Set(groups)) {
    if ((await groupSize(db, g)) < cfg.emergencyThreshold) await dissolveGroup(db, g);
  }
}
