// Проверки показания до файла. Учётная система проверяет только после записи, поэтому всё ловим здесь:
// прибор действует, однотарифный, поверка не просрочена, цифр не больше разрядности, не меньше прошлого.
// Необычное (нет прошлого показания, скачок расхода) — принимаем, но решает сотрудник.

export type Problem = 'no_previous' | 'jump' | 'less_than_previous' | 'too_long' | 'verification_overdue' | 'inactive' | 'multi_tariff';

export interface MeterFacts {
  active: boolean;
  tariffs: number | null;
  digits: number | null;
  nextVerificationOn: string | null;
  last: { value: string; readOn: string } | null;
  /** Расход за последние месяцы (из учётной системы), новые первыми. */
  consumptions: string[];
}

export type Verdict =
  | { status: 'accepted'; problem: null }
  | { status: 'review'; problem: 'no_previous' | 'jump' }
  | { status: 'rejected'; problem: Exclude<Problem, 'no_previous' | 'jump'> };

/** Скачок: расход больше пятикратного среднего и больше 10 единиц. Среднее — по 3 и более месяцам с расходом. */
export const JUMP_TIMES = 5;
export const JUMP_MIN = 10;

/** «125,25», «00125.250» → «125.25»; не число — null. До 12 цифр до запятой и до 3 после. */
export function parseReading(text: string): string | null {
  const t = text.replace(/\s/g, '').replace(',', '.');
  const m = /^(\d{1,12})(?:\.(\d{1,3}))?$/.exec(t);
  if (!m) return null;
  const int = m[1]!.replace(/^0+(?=\d)/, '');
  const frac = (m[2] ?? '').replace(/0+$/, '');
  return frac ? `${int}.${frac}` : int;
}

export function checkReading(m: MeterFacts, value: string, today: string): Verdict {
  if (!m.active) return { status: 'rejected', problem: 'inactive' };
  if ((m.tariffs ?? 1) > 1) return { status: 'rejected', problem: 'multi_tariff' };
  if (m.nextVerificationOn && m.nextVerificationOn < today) return { status: 'rejected', problem: 'verification_overdue' };
  if (m.digits && value.split('.')[0]!.length > m.digits) return { status: 'rejected', problem: 'too_long' };
  if (!m.last) return { status: 'review', problem: 'no_previous' };
  const delta = Number(value) - Number(m.last.value);
  if (delta < 0) return { status: 'rejected', problem: 'less_than_previous' };
  const used = m.consumptions.map(Number).filter((c) => c > 0);
  if (used.length >= 3) {
    const avg = used.reduce((a, b) => a + b, 0) / used.length;
    if (delta > Math.max(JUMP_TIMES * avg, JUMP_MIN)) return { status: 'review', problem: 'jump' };
  }
  return { status: 'accepted', problem: null };
}
