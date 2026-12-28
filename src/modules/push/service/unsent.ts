// Уведомления, которые не ушли из-за сбоя Firebase или интернета: их пробуют снова, пока событие свежее.
// Память — в самом ядре, в базе только разобранные записи. Ядро перезапустили — телефон в худшем случае получит
// уведомление второй раз, но не останется без него.
import type { RecentEntry } from '../../journal/index.ts';

interface Unsent {
  /** Когда случилось само событие. */
  at: number;
  tries: number;
  next: number;
  /** Телефоны, на которые уже ушло: второй раз им не шлём. */
  got: Set<string>;
}

const MAX_WAIT_SEC = 120;
const unsent = new Map<string, Unsent>();

/** Записи, которым пора. Что не уходило раньше — последним: телефон, на котором связь рвётся каждый раз, не держит остальных. */
export function due(entries: RecentEntry[], now: Date, windowMs: number): RecentEntry[] {
  for (const [id, u] of unsent) if (u.at < now.getTime() - windowMs) unsent.delete(id);
  const tries = (e: RecentEntry) => unsent.get(e.id)?.tries ?? 0;
  return entries.filter((e) => (unsent.get(e.id)?.next ?? 0) <= now.getTime()).sort((a, b) => tries(a) - tries(b));
}

/** Телефоны, до которых запись уже дошла. Список живёт до конца работы над ней, даже если проход оборвётся. */
export function reached(e: RecentEntry): Set<string> {
  const known = unsent.get(e.id) ?? { at: new Date(e.at).getTime(), tries: 0, next: 0, got: new Set<string>() };
  unsent.set(e.id, known);
  return known.got;
}

/** Попробовать позже: не раньше, чем просит Firebase, и с каждым разом реже. */
export function later(e: RecentEntry, now: Date, waitSec: number): void {
  const u = unsent.get(e.id);
  if (!u) return;
  u.next = now.getTime() + Math.max(waitSec, Math.min(MAX_WAIT_SEC, 10 * 2 ** u.tries)) * 1000;
  u.tries += 1;
}

export const settled = (e: RecentEntry): void => void unsent.delete(e.id);
