// Время сигнала: рабочие часы организации и следующий срок. Без базы.
import { intakeAt, type SignalRule, type SignalRules } from '../../settings/index.ts';

export const MINUTE = 60_000;
export const plus = (at: Date, minutes: number): Date => new Date(at.getTime() + minutes * MINUTE);

export const isWorkTime = (rules: SignalRules, at: Date): boolean => intakeAt(rules.workHours, at).open;

/** Начало ближайшего рабочего времени с точностью до пяти минут; рабочих дней впереди нет — через сутки. */
export function nextWorkTime(rules: SignalRules, at: Date): Date {
  const next = intakeAt(rules.workHours, at).next;
  if (!next) return plus(at, 24 * 60);
  // Подходим к началу дня по часам, а не сложением суток: переход на другое время не сдвигает сигнал.
  let t = plus(at, 5 - (at.getUTCMinutes() % 5));
  t = new Date(Math.floor(t.getTime() / MINUTE) * MINUTE);
  const limit = at.getTime() + (next.inDays + 1) * 24 * 60 * MINUTE;
  while (t.getTime() < limit && !isWorkTime(rules, t)) t = plus(t, 5);
  return t;
}

/** Когда идти дальше, если после ступени step сигнал никто не примет. */
export const dueAfter = (rule: SignalRule, step: number, at: Date): Date =>
  plus(at, step < rule.steps.length - 1 ? rule.steps[step + 1]!.afterMinutes : rule.repeatMinutes);

/** Местные дата и время ЧЧ:ММ. */
export function localTime(timeZone: string, at: Date): { date: string; time: string } {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
