import type { Queryable } from '../../../db/pool.ts';
import { DEFAULT_HOURS, type BotHours } from '../service/bot-hours.ts';
import { DEFAULT_SIGNAL_RULES, type SignalRules } from '../service/signal-rules.ts';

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
  /** Счёт жителя в боте: проверка личности и показ долга, оплат, квитанции. */
  residentAccounts: boolean;
  /** Напоминания о поверке жителям с подтверждённой привязкой счёта. */
  meterReminders: boolean;
  /** Файл показаний для загрузки в учётную систему сотрудником. */
  readingsExport: boolean;
  /** Домовые чаты: массовая проблема из чата — задача «Создано ИИ». */
  houseChats: boolean;
  /** Сколько разных жителей за houseChatWindowMinutes нужно для задачи; при опасности — houseChatHazardReporters. */
  houseChatReporters: number;
  houseChatHazardReporters: number;
  houseChatWindowMinutes: number;
  /** Не больше стольких задач из одного чата в сутки. */
  houseChatDailyTasks: number;
  /** Сколько минут ждать ответа службы на передачу; второе — при «возможной аварии». */
  handoverMinutes: number;
  handoverEmergencyMinutes: number;
  /** Предлагать заявки дежурным исполнителям (доставка on_duty). Выключено, пока не проверены уведомления на телефоне. */
  taskOffers: boolean;
  /** Часы приёма заявок ботом. */
  botHours: BotHours;
  /** Порядок и сроки сигналов сотрудникам. */
  signalRules: SignalRules;
}

export const DEFAULTS: OrgSettings = { honorDispatcherClosed: false, emergencyThreshold: 3, emergencyWindowMinutes: 60, secondFactorRoles: [],
  messengerLogin: false, aiSuggestions: false, residentReplies: false, residentAi: false, residentAccounts: false, meterReminders: false, readingsExport: false,
  houseChats: false, houseChatReporters: 3, houseChatHazardReporters: 2, houseChatWindowMinutes: 120, houseChatDailyTasks: 3, handoverMinutes: 30, handoverEmergencyMinutes: 10,
  taskOffers: false, botHours: DEFAULT_HOURS, signalRules: DEFAULT_SIGNAL_RULES };

/** Настройка → столбец core.org_settings. */
const COLUMNS: Record<keyof OrgSettings, string> = {
  honorDispatcherClosed: 'honor_dispatcher_closed', emergencyThreshold: 'emergency_threshold', emergencyWindowMinutes: 'emergency_window_minutes',
  secondFactorRoles: 'second_factor_roles', messengerLogin: 'messenger_login', aiSuggestions: 'ai_suggestions', residentReplies: 'resident_replies',
  residentAi: 'resident_ai', residentAccounts: 'resident_accounts', meterReminders: 'meter_reminders', readingsExport: 'readings_export',
  houseChats: 'house_chats', houseChatReporters: 'house_chat_reporters', houseChatHazardReporters: 'house_chat_hazard_reporters',
  houseChatWindowMinutes: 'house_chat_window_minutes', houseChatDailyTasks: 'house_chat_daily_tasks', handoverMinutes: 'handover_minutes', handoverEmergencyMinutes: 'handover_emergency_minutes',
  taskOffers: 'task_offers', botHours: 'bot_hours', signalRules: 'signal_rules',
};
const KEYS = Object.keys(COLUMNS) as (keyof OrgSettings)[];

/** Настройки организации (видна одна организация — правило строк). Нет строки — значения по умолчанию. */
export async function getOrgSettings(db: Queryable): Promise<OrgSettings> {
  const { rows } = await db.query<OrgSettings>(`select ${KEYS.map((k) => `${COLUMNS[k]} as "${k}"`).join(', ')} from core.org_settings`);
  return rows[0] ? { ...rows[0], botHours: rows[0].botHours ?? DEFAULT_HOURS, signalRules: { ...DEFAULT_SIGNAL_RULES, ...rows[0].signalRules } } : DEFAULTS;
}

/** Правки настроек — по очереди. */
export async function lockOrgSettings(db: Queryable): Promise<void> {
  await db.query('select 1 from core.org_settings for no key update');
}

export async function saveOrgSettings(db: Queryable, orgId: string, s: OrgSettings): Promise<void> {
  await db.query(
    `insert into core.org_settings (org_id, ${KEYS.map((k) => COLUMNS[k]).join(', ')})
     values ($1, ${KEYS.map((_, i) => `$${i + 2}`).join(', ')})
     on conflict (org_id) do update set ${KEYS.map((k) => `${COLUMNS[k]} = excluded.${COLUMNS[k]}`).join(', ')}, updated_at = now()`,
    [orgId, ...KEYS.map((k) => (k === 'botHours' || k === 'signalRules' ? JSON.stringify(s[k]) : s[k]))],
  );
}
