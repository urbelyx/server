// Часы приёма заявок ботом: открыт ли приём сейчас и когда откроется. Без базы и часов: время передаёт вызывающий.
import { badRequest } from '../../../http/errors.ts';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
type Day = (typeof DAYS)[number];
export interface BotDay {
  open: boolean;
  from: string;
  to: string;
}
export interface BotHours {
  mode: 'always' | 'schedule';
  timezone: string;
  week: Record<Day, BotDay>;
  /** Нерабочие даты и рабочие выходные, ГГГГ-ММ-ДД. */
  closedDates: string[];
  openDates: string[];
}

const work: BotDay = { open: true, from: '08:00', to: '17:30' };
const rest: BotDay = { open: false, from: '08:00', to: '17:30' };
/** По умолчанию — круглосуточно; график заполнен заранее, чтобы включить его одной галочкой. */
export const DEFAULT_HOURS: BotHours = {
  mode: 'always', timezone: 'Asia/Yekaterinburg', week: { mon: work, tue: work, wed: work, thu: work, fri: work, sat: rest, sun: rest },
  closedDates: [], openDates: [],
};

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const realDate = (d: string) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

/** То, чего не проверяет форма договора: порядок времени, настоящие даты, часовой пояс, хотя бы один рабочий день. */
export function checkHours(h: BotHours): void {
  try {
    new Intl.DateTimeFormat('ru-RU', { timeZone: h.timezone });
  } catch {
    throw badRequest('Часовой пояс не распознан');
  }
  if (DAYS.some((d) => minutes(h.week[d].from) >= minutes(h.week[d].to))) throw badRequest('Начало дня должно быть раньше конца');
  if (h.mode === 'schedule' && !DAYS.some((d) => h.week[d].open)) throw badRequest('Отметьте хотя бы один рабочий день');
  if (![...h.closedDates, ...h.openDates].every(realDate)) throw badRequest('Такой даты нет в календаре');
  if (h.closedDates.some((d) => h.openDates.includes(d))) throw badRequest('Дата указана и как рабочая, и как нерабочая');
}

function localParts(now: Date, timeZone: string) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const weekday = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function windowOf(h: BotHours, date: string): BotDay | null {
  if (h.closedDates.includes(date)) return null;
  const day = h.week[DAYS[weekday(date)]!];
  return day.open || h.openDates.includes(date) ? day : null;
}

export interface Intake {
  open: boolean;
  /** Когда откроется: сколько дней ждать, день недели (0 — понедельник) и время. null — открыт или рабочих дней впереди нет. */
  next: { inDays: number; weekday: number; date: string; from: string } | null;
}

export function intakeAt(h: BotHours, now: Date): Intake {
  if (h.mode === 'always') return { open: true, next: null };
  const local = localParts(now, h.timezone);
  const today = windowOf(h, local.date);
  if (today && local.minutes >= minutes(today.from) && local.minutes < minutes(today.to)) return { open: true, next: null };
  const first = today && local.minutes < minutes(today.from) ? 0 : 1;
  for (let i = first; i <= 400; i++) {
    const date = addDays(local.date, i);
    const w = windowOf(h, date);
    if (w) return { open: false, next: { inDays: i, weekday: weekday(date), date, from: w.from } };
  }
  return { open: false, next: null };
}
