// Подбор исполнителей без базы: кто подходит, кто свободен сейчас, когда ближайшая смена, кому предлагать первым.
export type DispatchState = 'queued' | 'waiting_shift' | 'offering' | 'alerted' | 'manual' | 'closed';
export type DispatchReason =
  | 'not_accepted' | 'all_declined' | 'no_candidates' | 'no_schedule' | 'no_specialty' | 'due_before_shift' | 'switched_off';

/** Подбор идёт сам: заявку нельзя взять в обход предложений. */
const RUNNING: string[] = ['queued', 'waiting_shift', 'offering'];
export const isRunning = (d: { state: string } | null | undefined): boolean => Boolean(d && RUNNING.includes(d.state));

/** Авария или опасность: свой порядок, без подбора. */
export const isUrgent = (t: { emergency: boolean }) => t.emergency;

/** Подбора у заявки нет (служба не раздаёт предложениями, раздачу выключили, авария): её берут из очереди службы. */
export function outsideDispatch(t: { dispatch: { state: string; reason: string | null } | null; emergency: boolean }) {
  return !t.dispatch || t.dispatch.state === 'closed' || t.dispatch.reason === 'switched_off' || isUrgent(t);
}

/**
 * Что мешает взять заявку самому, без предложения (решение владельца 23.12): первые минуты действует подбор, потом
 * может любой подходящий. Отказались все или специальность не указана — назначает только человек. null — ничего.
 */
export function selfTakeBar(d: { state: string; reason: string | null; startedAt: Date }, alertMinutes: number, at: Date) {
  if (isRunning(d)) return 'offers_active' as const;
  if (d.reason === 'all_declined' || d.reason === 'no_specialty') return 'manual_only' as const;
  // «Никто не принял» ставится, когда время вышло; без предложений считаем от начала подбора.
  if (d.state === 'manual' && at.getTime() < d.startedAt.getTime() + alertMinutes * 60_000) return 'too_early' as const;
  return null;
}

/** Отрезок времени, миллисекунды: [from, to). */
export interface Span { from: number; to: number }

export interface Worker {
  id: string;
  specialties: string[];
  /** Начальник отметил «не на связи». */
  offline: boolean;
  shifts: Span[];
  absences: Span[];
  /** Вес назначенных, начатых и ещё не отвеченных предложений (сложность 1–3). */
  load: number;
  /** Сколько предложений ждут ответа и не просрочены. */
  pending: number;
  /** Когда предлагали последний раз; null — ни разу. */
  lastOfferedAt: number | null;
}

export interface WorkNeed { specialties: string[]; universal: boolean }

const MINUTE = 60_000;

/** Смены встык — одна: у кого следом стоит вторая смена, у того время ещё есть. */
export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (last && s.from <= last.to + MINUTE) last.to = Math.max(last.to, s.to);
    else out.push({ ...s });
  }
  return out;
}

/** Когда сотрудник работает: смены без отпусков, больничных и отгулов. */
export function workWindows(w: Pick<Worker, 'shifts' | 'absences'>): Span[] {
  let windows = mergeSpans(w.shifts);
  for (const a of w.absences) {
    windows = windows.flatMap((s) => {
      if (a.to <= s.from || a.from >= s.to) return [s];
      return [{ from: s.from, to: a.from }, { from: a.to, to: s.to }].filter((x) => x.to > x.from);
    });
  }
  return windows;
}

/** Идёт ли отрезок сейчас и осталось ли в нём не меньше нужного. */
const enough = (spans: Span[], now: number, minMs: number) =>
  spans.some((s) => s.from <= now && s.to > now && s.to - now >= minMs);

export const suits = (need: WorkNeed, w: Worker) => need.universal || need.specialties.some((s) => w.specialties.includes(s));

/** Почему сотрудник не может взять заявку сейчас. */
export type Unfit = 'not_in_service' | 'not_qualified' | 'off_shift' | 'unavailable';

/**
 * Может ли тот, кому уже предложили, взять заявку: с тех пор могли отозвать специальность, кончиться смена, начаться
 * отпуск. Остаток смены здесь не важен: успеет ли, решает сам человек. null — может.
 */
export function whyUnfit(need: WorkNeed | null, w: Worker | undefined, at: Date): Unfit | null {
  if (!w) return 'not_in_service';
  if (!need || !suits(need, w)) return 'not_qualified';
  if (w.offline) return 'unavailable';
  const now = at.getTime();
  if (enough(workWindows(w), now, 0)) return null;
  return enough(mergeSpans(w.shifts), now, 0) ? 'unavailable' : 'off_shift';
}

/** Прямо отмечен отсутствующим или «не на связи». Пустой график и незаполненная специальность отметкой не считаются. */
export const markedAway = (w: Pick<Worker, 'offline' | 'absences'> | undefined, at: Date): boolean =>
  w !== undefined && (w.offline || enough(w.absences, at.getTime(), 0));

function nextStart(w: Worker, now: number, minMs: number): number | null {
  const starts = workWindows(w).filter((s) => s.from > now && s.to - s.from >= minMs).map((s) => s.from);
  return starts.length ? Math.min(...starts) : null;
}

/** Сначала наименее загруженный; при равной загрузке — кому дольше не предлагали. */
export function byLoad(a: Worker, b: Worker): number {
  return a.load - b.load || (a.lastOfferedAt ?? 0) - (b.lastOfferedAt ?? 0) || (a.id < b.id ? -1 : 1);
}

export type Decision =
  | { kind: 'offer'; free: Worker[] }
  | { kind: 'wait'; until: number; alert: 'no_candidates' | null }
  | { kind: 'manual'; reason: DispatchReason };

/**
 * Что делать с заявкой сейчас.
 * Есть свободные подходящие — предлагать. Служба не работает — ждать ближайшей подходящей смены. Смена идёт,
 * а подходящих нет — сразу сообщить людям (и всё равно ждать подходящую смену, если она известна).
 * Нет специальности у вида работ или графика — только человек.
 */
export function decide(need: WorkNeed | null, workers: Worker[], minShiftMinutes: number, at: Date): Decision {
  const now = at.getTime();
  const minMs = minShiftMinutes * MINUTE;
  if (!need || (!need.universal && need.specialties.length === 0)) return { kind: 'manual', reason: 'no_specialty' };
  const fit = workers.filter((w) => suits(need, w));
  if (fit.length === 0) return { kind: 'manual', reason: 'no_candidates' };
  const free = fit.filter((w) => !w.offline && enough(workWindows(w), now, minMs)).sort(byLoad);
  if (free.length) return { kind: 'offer', free };
  const starts = fit.map((w) => nextStart(w, now, minMs)).filter((x): x is number => x !== null);
  const until = starts.length ? Math.min(...starts) : null;
  // Работает ли служба — по графику, без отсутствий: заболел единственный дежурный — это «смена идёт, а людей нет».
  const working = workers.some((w) => enough(mergeSpans(w.shifts), now, minMs));
  if (until !== null) return { kind: 'wait', until, alert: working ? 'no_candidates' : null };
  return { kind: 'manual', reason: working ? 'no_candidates' : 'no_schedule' };
}
