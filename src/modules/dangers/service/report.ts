// Что сказанное значит для записей: новая опасность, снова о той же или стало хуже. По умолчанию опасности отдельные —
// одна она или несколько, решает человек.
import type { PoolClient } from 'pg';
import { merged, relationOf, type DangerPlace, type HazardKind, type Mention } from '../../hazard/index.ts';
import { insertDanger, openOf, saidAgain, touch, type OpenDanger, type Source } from '../repo/dangers.ts';

export interface Saying {
  mentions: Mention[];
  /** По словам стало хуже: повтор снова зовёт всех. */
  worse: boolean;
  source: Source;
}

export interface Reported {
  id: string;
  kind: HazardKind;
  /** Опасность новая: такой по этой заявке не вели или она в другом месте. */
  fresh: boolean;
  /** Звать всех: новая или стало хуже. Иначе это повтор, о нём узнает только принявший. */
  alert: boolean;
}

interface Hit {
  danger: OpenDanger;
  reports: { id: string; place: DangerPlace | null }[];
}

/** Какие записи этой заявки имеют в виду; пусто — опасность новая. */
function meant(open: OpenDanger[], m: Mention): Hit[] {
  const same = open.filter((d) => d.kind === m.kind);
  // Место не названо: угадывать, о какой из них речь, нельзя — обо всех сразу.
  if (!m.place) return same.map((danger) => ({ danger, reports: danger.reports }));
  const all = same.flatMap((danger) => danger.reports.map((report) => ({ danger, report, how: relationOf(report.place, m.place!) })));
  const hit = all.find((x) => x.how === 'same') ?? (m.also ? undefined : all.find((x) => x.how === 'finer'));
  return hit ? [{ danger: hit.danger, reports: [hit.report] }] : [];
}

/** Записать сказанное по заявке. Её строку уже занял вызывающий: два сообщения об одной заявке разбираются по очереди. */
export async function reportDangers(db: PoolClient, task: { id: string; orgId: string }, s: Saying): Promise<Reported[]> {
  const open = await openOf(db, task.id);
  const fresh = new Set<string>();
  const out = new Map<string, Reported>();
  for (const m of s.mentions) {
    const hits = meant(open, m);
    if (!hits.length) {
      const { id, reportIds } = await insertDanger(db, { orgId: task.orgId, kind: m.kind, news: 'alert', reports: [{ taskId: task.id, source: s.source, place: m.place }] });
      open.push({ id, kind: m.kind, reports: [{ id: reportIds[0]!, place: m.place }] });
      fresh.add(id);
      out.set(id, { id, kind: m.kind, fresh: true, alert: true });
    }
    for (const { danger, reports } of hits) {
      if (!fresh.has(danger.id)) await touch(db, [danger.id], s.worse ? 'alert' : 'repeat');
      for (const r of reports) {
        if (m.place) r.place = merged(r.place, m.place);
        await saidAgain(db, r.id, r.place);
      }
      const isFresh = fresh.has(danger.id);
      out.set(danger.id, { id: danger.id, kind: m.kind, fresh: isFresh, alert: s.worse || isFresh });
    }
  }
  return [...out.values()];
}
