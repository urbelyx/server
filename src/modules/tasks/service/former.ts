// Что идёт и что закончено, по журналу — теми же правилами, что у предыдущей версии ядра. Без базы и часов.
import type { FormerKind } from '../../dangers/index.ts';
import type { Fact } from '../repo/former-dangers.ts';

export type JournalKind = FormerKind | 'requests';

export interface OpenFact {
  /** Первое и последнее упоминание, которые записала предыдущая версия, после последнего решения человека; null — она о ней не писала. */
  theirs: { first: Date; last: Date } | null;
}

/** Незаконченные опасности заявки: последнее упоминание позже последнего решения. facts — старые сверху. */
export function openByJournal(facts: Fact[]): Map<JournalKind, OpenFact> {
  const open = new Map<JournalKind, OpenFact>();
  for (const f of facts) {
    for (const k of f.ended) open.delete(k as JournalKind);
    for (const k of f.named as JournalKind[]) {
      const { theirs } = open.get(k) ?? { theirs: null };
      open.set(k, { theirs: f.ours ? theirs : { first: theirs?.first ?? f.at, last: f.at } });
    }
  }
  return open;
}

const FINAL = ['tasks.emergency_resolved', 'tasks.emergency_dismissed'];

/** Первое решение предыдущей версии об этом виде опасности позже since: человек закончил её саму или всю аварию. */
export const decidedAfter = (facts: Fact[], kind: JournalKind, since: Date): Fact | undefined =>
  facts.find((f) => !f.ours && f.at > since && (FINAL.includes(f.action) || f.ended.includes(kind)));
