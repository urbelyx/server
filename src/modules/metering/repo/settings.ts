// Настройки учёта по приборам (metering.settings). Нет строки — значения по умолчанию.
import type { Queryable } from '../../../db/pool.ts';

export interface MeteringSettings {
  outageDays: number;
  massShare: number;
  taskMode: 'off' | 'quiet' | 'normal';
  workTypeId: string | null;
}

export const DEFAULTS: MeteringSettings = { outageDays: 3, massShare: 0.3, taskMode: 'quiet', workTypeId: null };

export async function getSettings(db: Queryable): Promise<MeteringSettings> {
  const { rows } = await db.query<MeteringSettings>(
    `select outage_days as "outageDays", mass_share::float8 as "massShare", task_mode as "taskMode",
       work_type_id as "workTypeId" from metering.settings`,
  );
  return rows[0] ?? { ...DEFAULTS };
}

export async function saveSettings(db: Queryable, orgId: string, s: MeteringSettings): Promise<void> {
  await db.query(
    `insert into metering.settings (org_id, outage_days, mass_share, task_mode, work_type_id) values ($1, $2, $3, $4, $5)
     on conflict (org_id) do update set outage_days = excluded.outage_days, mass_share = excluded.mass_share,
       task_mode = excluded.task_mode, work_type_id = excluded.work_type_id, updated_at = now()`,
    [orgId, s.outageDays, s.massShare, s.taskMode, s.workTypeId],
  );
}
