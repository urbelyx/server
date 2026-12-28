// Состояние, которое оставила предыдущая версия ядра: сигналы, пометки и журнал есть, записей об опасностях нет или они не обновлены.
import { withOrg } from '../db/pool.ts';
import { adoptDangers } from '../modules/tasks/index.ts';
import type { TestDb } from './db.ts';

/** Перенос при запуске ядра. */
export const adoptNow = (t: TestDb, orgId: string) => withOrg(t.appPool, orgId, (db) => adoptDangers(db, orgId));

/** Отметка «возможная авария» есть, записи об опасности нет — её заводит перенос. */
export async function formerEmergency(t: TestDb, orgId: string, taskId: string): Promise<void> {
  await t.admin.query(`update core.tasks set emergency_group = gen_random_uuid(), escalation_level = 2, escalated_at = '2026-01-01' where id = $1`, [taskId]);
  await adoptNow(t, orgId);
}

/** Сделать что-то так, как это сделала бы предыдущая версия: записей об опасностях она не видит и не меняет, номеров в журнал не пишет. */
export async function asFormer<T>(t: TestDb, orgId: string, act: () => Promise<T>): Promise<T> {
  const since = (await t.admin.query(`select clock_timestamp()::text as at`)).rows[0].at as string;
  const rows = async (table: string) => (await t.admin.query(
    `select coalesce(jsonb_agg(to_jsonb(x)), '[]') as list from core.${table} x where org_id = $1`, [orgId])).rows[0].list as unknown[];
  const [dangers, reports] = [await rows('dangers'), await rows('danger_reports')];
  const result = await act();
  const db = await t.admin.connect();
  try {
    // Журнал не правится и не чистится: запрет снимаем только для этого подключения и только на время подмены.
    await db.query(`begin`);
    await db.query(`set local session_replication_role = replica`);
    await db.query(`delete from core.danger_reports where org_id = $1`, [orgId]);
    await db.query(`delete from core.dangers where org_id = $1`, [orgId]);
    await db.query(`insert into core.dangers select * from jsonb_populate_recordset(null::core.dangers, $1)`, [JSON.stringify(dangers)]);
    await db.query(`insert into core.danger_reports select * from jsonb_populate_recordset(null::core.danger_reports, $1)`, [JSON.stringify(reports)]);
    await db.query(`update audit.journal set details = details - 'dangerIds' where org_id = $1 and created_at >= $2::timestamptz`, [orgId, since]);
    await db.query(`commit`);
  } finally {
    db.release();
  }
  return result;
}
