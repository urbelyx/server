// Состояние, которое оставила предыдущая версия ядра: отметка «возможная авария» есть, записи об опасности нет — её заводит перенос.
import { withOrg } from '../db/pool.ts';
import { adoptDangers } from '../modules/tasks/index.ts';
import type { TestDb } from './db.ts';

export async function formerEmergency(t: TestDb, orgId: string, taskId: string): Promise<void> {
  await t.admin.query(`update core.tasks set emergency_group = gen_random_uuid(), escalation_level = 2, escalated_at = '2026-01-01' where id = $1`, [taskId]);
  await withOrg(t.appPool, orgId, (db) => adoptDangers(db, orgId));
}
