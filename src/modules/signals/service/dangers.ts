// Опасности на карточках сигнала и заявки. Каждая — своя строка со своим номером: снимают их по отдельности.
import type { PoolClient } from 'pg';
import { historyOf, type DangerCode, type EndedHow, type Source } from '../../dangers/index.ts';
import { placeText, whereIs } from '../../hazard/index.ts';
import type { Principal } from '../../rights/index.ts';
import { taskToView } from '../../tasks/index.ts';
import type { HeldDanger, HeldReport } from '../repo/dangers.ts';
import { versionOf } from './version.ts';

export interface DangerReport {
  id: string;
  taskId: string;
  taskNumber: number;
  source: Source;
  /** Пусто — место не назвали или заявка сотруднику не видна. */
  place: string | null;
  firstAt: string;
  at: string;
}

export interface SignalDanger {
  id: string;
  /** Состав опасности: возвращается вместе с решением о ней. */
  version: string;
  kind: DangerCode;
  title: string;
  foundAt: string;
  at: string;
  /** Все названные места: одна опасность могла распространиться. */
  places: string[];
  reports: DangerReport[];
}

/** Опасность глазами одной заявки. parted — заявка оказалась о другой: разделил человек или ей исправили адрес. */
export interface TaskDanger {
  id: string;
  kind: DangerCode;
  title: string;
  state: 'active' | 'parted' | EndedHow;
  foundAt: string;
  at: string;
  places: string[];
  source: Source;
  endedAt: string | null;
  /** Пусто — закончило само ядро. */
  endedBy: { id: string; name: string } | null;
  basis: string | null;
  mergedInto: string | null;
}

const iso = (at: string | Date) => new Date(at).toISOString();
const known = (places: (string | null)[]) => [...new Set(places.filter((p): p is string => p !== null))];

/** sees — видна ли человеку заявка: место, как и адрес, есть только у неё. */
export const cardDangers = (list: HeldDanger[], sees: (r: HeldReport) => boolean): SignalDanger[] => list.map((d) => {
  const reports = d.reports.map((r): DangerReport => ({
    id: r.id, taskId: r.taskId, taskNumber: r.taskNumber, source: r.source, place: sees(r) ? placeText(whereIs(r.said, r.address)) : null,
    firstAt: iso(r.firstAt), at: iso(r.at),
  }));
  const places = d.kind === 'requests' ? [] : known(reports.map((r) => r.place));
  return { id: d.id, version: versionOf(d), kind: d.kind, title: d.title, foundAt: iso(d.foundAt), at: iso(d.at), places, reports };
});

/** Последнее упоминание незаконченной опасности. */
export const lastAt = (list: { at: string | Date }[]): string | null =>
  list.length ? new Date(Math.max(...list.map((d) => new Date(d.at).getTime()))).toISOString() : null;

/** Все опасности заявки: что идёт и чем закончились прежние, кто и на каком основании решил. */
export async function taskDangers(db: PoolClient, me: Principal, taskId: string): Promise<{ items: TaskDanger[] }> {
  const { address } = await taskToView(db, me, taskId);
  const list = await historyOf(db, taskId);
  return { items: list.map(({ reports, endedHow, ...d }) => {
    const here = reports.filter((r) => r.leftAt === null);
    const gone = here.length ? null : reports.at(-1)!;
    const over = gone ? { state: 'parted' as const, endedAt: iso(gone.leftAt!), endedBy: null, basis: gone.leftBasis, mergedInto: null }
      : { state: endedHow ?? 'active' as const, endedAt: d.endedAt && iso(d.endedAt), endedBy: d.endedBy, basis: d.basis, mergedInto: d.mergedInto };
    const where = d.kind === 'requests' ? [] : known((gone ? reports : here).map((r) => placeText(whereIs(r.said, address))));
    return { id: d.id, kind: d.kind, title: d.title, foundAt: iso(d.foundAt), at: iso(d.at), places: where, source: reports[0]!.source, ...over };
  }) };
}
