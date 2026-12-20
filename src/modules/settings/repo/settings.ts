import type { Queryable } from '../../../db/pool.ts';

export interface OrgSettings {
  /** Учитывать отметку «закрыто диспетчером» из учётной системы: задача создаётся уже закрытой. */
  honorDispatcherClosed: boolean;
  /** Сколько обращений по одному дому за окно времени дают пометку «возможная авария». */
  emergencyThreshold: number;
  emergencyWindowMinutes: number;
  /** Роли, для которых второй шаг входа обязателен. */
  secondFactorRoles: string[];
}

export const DEFAULTS: OrgSettings = { honorDispatcherClosed: false, emergencyThreshold: 3, emergencyWindowMinutes: 60, secondFactorRoles: [] };

/** Настройки организации (видна одна организация — правило строк). Нет строки — значения по умолчанию. */
export async function getOrgSettings(db: Queryable): Promise<OrgSettings> {
  const { rows } = await db.query<OrgSettings>(
    `select honor_dispatcher_closed as "honorDispatcherClosed", emergency_threshold as "emergencyThreshold",
       emergency_window_minutes as "emergencyWindowMinutes", second_factor_roles as "secondFactorRoles"
     from core.org_settings`,
  );
  return rows[0] ?? DEFAULTS;
}

export async function saveOrgSettings(db: Queryable, orgId: string, s: OrgSettings): Promise<void> {
  await db.query(
    `insert into core.org_settings (org_id, honor_dispatcher_closed, emergency_threshold, emergency_window_minutes, second_factor_roles)
     values ($1, $2, $3, $4, $5)
     on conflict (org_id) do update set honor_dispatcher_closed = excluded.honor_dispatcher_closed,
       emergency_threshold = excluded.emergency_threshold,
       emergency_window_minutes = excluded.emergency_window_minutes,
       second_factor_roles = excluded.second_factor_roles, updated_at = now()`,
    [orgId, s.honorDispatcherClosed, s.emergencyThreshold, s.emergencyWindowMinutes, s.secondFactorRoles],
  );
}
