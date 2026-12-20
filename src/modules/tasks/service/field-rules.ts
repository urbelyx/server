// Правила задач по электроэнергии (как в старой системе, docs/debts/power-jobs.md). Чистые функции.
import { badRequest } from '../../../http/errors.ts';

export type PowerKind = 'cutoff' | 'restore';
export type Outcome = 'done' | 'no_access' | 'refused' | 'paid' | 'meter_inside' | 'unsafe' | 'other';

/** Раздел XI Правил 354: отключать можно не раньше чем через 20 дней после доставки уведомления. */
export const NOTICE_WAIT_DAYS = 20;
export const DUE_DAYS: Record<PowerKind, number> = { restore: 2, cutoff: 5 };
export const ACTIONS: Record<PowerKind, string> = { cutoff: 'Отключить электроэнергию', restore: 'Подключить электроэнергию' };
export const TOPICS: Record<PowerKind, { code: string; title: string }> = {
  cutoff: { code: 'power_cutoff', title: 'Приостановление электроснабжения' },
  restore: { code: 'power_restore', title: 'Возобновление электроснабжения' },
};
export const OUTCOMES: Record<Outcome, string> = {
  done: 'Выполнено', no_access: 'Нет доступа к щиту', refused: 'Не пустили', paid: 'Показали оплату',
  meter_inside: 'Счётчик в квартире', unsafe: 'Опасно', other: 'Другое',
};

export const OUTCOMES_JSON = JSON.stringify(Object.entries(OUTCOMES).map(([code, label]) => ({ code, label })));

export interface FieldResult {
  outcome: Outcome;
  meterReading?: string;
  sealNumber?: string;
}

/** Результат электромонтёра: при «выполнено» нужны показание, а при отключении ещё и пломба. */
export function checkResult(kind: PowerKind, r: FieldResult | undefined): { outcome: Outcome; meterReading: string | null; sealNumber: string | null } {
  if (!r) throw badRequest('Выберите результат и укажите показания счётчика');
  const meter = r.meterReading?.trim().replace(',', '.') || null;
  const seal = r.sealNumber?.trim() || null;
  if (r.outcome === 'done' && !meter) throw badRequest('Укажите показания счётчика');
  if (r.outcome === 'done' && kind === 'cutoff' && !seal) throw badRequest('Укажите номер пломбы');
  return { outcome: r.outcome, meterReading: meter, sealNumber: seal };
}

const DAY = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const allowedFrom = (deliveredOn: string) => addDays(deliveredOn, NOTICE_WAIT_DAYS);

/** День организации (Сибай, UTC+5 круглый год). */
export const orgToday = (now = new Date()) => new Date(now.getTime() + 5 * 3_600_000).toISOString().slice(0, 10);

/** Выдача отключения: уведомление доставлено, не в будущем, и прошло 20 дней. */
export function checkNotice(deliveredOn: string | undefined, method: string | undefined, now = new Date()): void {
  if (!deliveredOn || !method) throw badRequest('Для отключения укажите дату и способ доставки письменного уведомления');
  const today = orgToday(now);
  if (deliveredOn > today) throw badRequest('Дата доставки уведомления не может быть в будущем');
  const from = allowedFrom(deliveredOn);
  if (from > today) {
    throw badRequest(`Отключать можно не раньше ${from.split('-').reverse().join('.')}: со дня доставки уведомления должно пройти ${NOTICE_WAIT_DAYS} дней`);
  }
}
