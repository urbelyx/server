import type { Queryable } from '../../../db/pool.ts';

export interface OrgSettings {
  /** Учитывать отметку «закрыто диспетчером» из учётной системы: задача создаётся уже закрытой. */
  honorDispatcherClosed: boolean;
  /** Сколько обращений по одному дому за окно времени дают пометку «возможная авария». */
  emergencyThreshold: number;
  emergencyWindowMinutes: number;
  /** Роли, для которых второй шаг входа обязателен. */
  secondFactorRoles: string[];
  /** Вход сотрудников в приложение через MAX. */
  messengerLogin: boolean;
  /** Подсказки помощника к задачам. */
  aiSuggestions: boolean;
  /** Ответ жителю из карточки задачи. */
  residentReplies: boolean;
  /** Разбор текста жителя помощником (ИИ). */
  residentAi: boolean;
}

export const DEFAULTS: OrgSettings = { honorDispatcherClosed: false, emergencyThreshold: 3, emergencyWindowMinutes: 60, secondFactorRoles: [],
  messengerLogin: false, aiSuggestions: false, residentReplies: false, residentAi: false };

/** Настройки организации (видна одна организация — правило строк). Нет строки — значения по умолчанию. */
export async function getOrgSettings(db: Queryable): Promise<OrgSettings> {
  const { rows } = await db.query<OrgSettings>(
    `select honor_dispatcher_closed as "honorDispatcherClosed", emergency_threshold as "emergencyThreshold",
       emergency_window_minutes as "emergencyWindowMinutes", second_factor_roles as "secondFactorRoles",
       messenger_login as "messengerLogin", ai_suggestions as "aiSuggestions", resident_replies as "residentReplies",
       resident_ai as "residentAi"
     from core.org_settings`,
  );
  return rows[0] ?? DEFAULTS;
}

export async function saveOrgSettings(db: Queryable, orgId: string, s: OrgSettings): Promise<void> {
  await db.query(
    `insert into core.org_settings (org_id, honor_dispatcher_closed, emergency_threshold, emergency_window_minutes, second_factor_roles,
       messenger_login, ai_suggestions, resident_replies, resident_ai)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (org_id) do update set honor_dispatcher_closed = excluded.honor_dispatcher_closed,
       emergency_threshold = excluded.emergency_threshold,
       emergency_window_minutes = excluded.emergency_window_minutes,
       second_factor_roles = excluded.second_factor_roles, messenger_login = excluded.messenger_login,
       ai_suggestions = excluded.ai_suggestions, resident_replies = excluded.resident_replies,
       resident_ai = excluded.resident_ai, updated_at = now()`,
    [orgId, s.honorDispatcherClosed, s.emergencyThreshold, s.emergencyWindowMinutes, s.secondFactorRoles,
      s.messengerLogin, s.aiSuggestions, s.residentReplies, s.residentAi],
  );
}
