import type { DangerKind } from '../../tasks/index.ts';
import { HAZARD_ORDER } from '../../hazard/index.ts';

export interface SignalDanger {
  kind: DangerKind;
  at: string;
}

const place = (k: DangerKind) => (k === 'requests' ? HAZARD_ORDER.length : HAZARD_ORDER.indexOf(k));

/** От самой опасной; время — в том же виде, что dangerAt. */
export const inOrder = (list: SignalDanger[]): SignalDanger[] =>
  [...list].sort((a, b) => place(a.kind) - place(b.kind)).map((d) => ({ kind: d.kind, at: new Date(d.at).toISOString() }));

/** Последнее упоминание незаконченной опасности. */
export const lastAt = (list: { at: string | Date }[]): string | null =>
  list.length ? new Date(Math.max(...list.map((d) => new Date(d.at).getTime()))).toISOString() : null;
