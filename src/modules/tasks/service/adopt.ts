// Действующие аварии при обновлении ядра. Предыдущая версия считает опасности по журналу, эта — по их записям; переносит само ядро при
// каждом запуске. Первое обновление и обновление после возврата на предыдущую версию — одно и то же: завести записи о том, что идёт и
// чего в них нет, и закончить то, что закончили там. Всё, что записала эта версия, второй раз не переносится.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrgRetry, type Queryable } from '../../../db/pool.ts';
import {
  countRequests, endFormer, formerKind, insertFormer, leaveFormer, markOf, plainOf, requestsOf, saidBefore, type FormerEnd, type News, type Source,
} from '../../dangers/index.ts';
import type { HazardKind } from '../../hazard/index.ts';
import { organizationIds } from '../repo/escalation.ts';
import * as repo from '../repo/former-dangers.ts';
import { decidedAfter, openByJournal, type JournalKind } from './former.ts';

const DECIDED = 'Решили в прежней версии программы: основание там не спрашивали';
const CLOSED = 'Заявку закрыли в прежней версии программы';

const SOURCE: Record<repo.Alarmed['source'], Source> = { manual: 'staff', call: 'call', messenger: 'resident' };

type Facts = Map<string, repo.Fact[]>;

const kindOf = (r: repo.KeptReport): JournalKind => (r.kind === 'requests' ? 'requests' : formerKind(r.kind));

/** Решение предыдущей версии об этом обращении; null — его не было. near — записи всех заявок той же группы. */
function decisionOn(r: repo.KeptReport, own: repo.Fact[], near: repo.Fact[]): FormerEnd | null {
  const f = decidedAfter(own, kindOf(r), r.at) ?? (r.kind === 'requests' ? decidedAfter(near, 'requests', r.at) : undefined);
  if (f) return { how: f.action.endsWith('_resolved') ? 'resolved' : 'dismissed', by: f.actorId, at: f.at, basis: DECIDED };
  // Решение о всей аварии записано у другой её заявки, а у этой видно по состоянию: сигнал закончен или группы больше нет.
  return r.resolved || (r.kind === 'requests' && r.group === null) ? { how: 'closed', by: null, at: new Date(), basis: DECIDED } : null;
}

/** Последнее из решений; то, где известен человек, важнее догадки по состоянию. */
function latest(ends: FormerEnd[]): FormerEnd {
  const signed = ends.filter((e) => e.by !== null);
  return (signed.length ? signed : ends).reduce((a, b) => (b.at > a.at ? b : a));
}

/** Записи, которые предыдущая версия закончила: сама опасность или только слова одной из заявок о ней. */
async function endDecided(db: PoolClient): Promise<void> {
  const rows = await repo.openReports(db);
  const groups = await repo.membersOf(db, [...new Set(rows.flatMap((r) => r.group ?? []))]);
  const facts = await repo.factsOf(db, [...new Set([...rows.map((r) => r.taskId), ...groups.map((m) => m.id)])]);
  const near = (group: string | null) => groups.filter((m) => m.subject === group).flatMap((m) => facts.get(m.id)!).sort((a, b) => a.at.getTime() - b.at.getTime());
  for (const id of new Set(rows.map((r) => r.dangerId))) {
    const live = rows.filter((r) => r.dangerId === id && r.live);
    const ends = live.flatMap((r) => {
      const e = decisionOn(r, facts.get(r.taskId)!, near(r.group));
      return e ? [{ ...e, reportId: r.reportId }] : [];
    });
    if (!live.length) await endFormer(db, id, { how: 'closed', by: null, at: new Date(), basis: CLOSED });
    else if (ends.length === live.length) await endFormer(db, id, latest(ends));
    else for (const e of ends) await leaveFormer(db, e.reportId, e.at, e.basis);
  }
}

/** Людей по этой аварии уже позвали — второй раз из-за обновления не зовём. */
const newsOf = (t: repo.Alarmed): News | null => (t.called && !t.bumped ? null : 'alert');

/** Названные опасности заявки, которых нет в записях. */
async function takeNamed(db: PoolClient, orgId: string, t: repo.Alarmed, facts: repo.Fact[], kept: repo.KeptReport[]): Promise<void> {
  for (const [kind, { theirs }] of openByJournal(facts)) {
    if (kind === 'requests' || !theirs) continue;
    const known = kept.filter((r) => kindOf(r) === kind);
    const open = known.find((r) => r.over === null);
    if (open) await saidBefore(db, open.dangerId, t.id, theirs.last);
    else if (!known.some((r) => r.over! >= theirs.last)) {
      const reports = [{ taskId: t.id, source: SOURCE[t.source] }];
      await insertFormer(db, { orgId, kind, news: newsOf(t), reports, foundAt: theirs.first, lastAt: theirs.last });
    }
  }
}

/** «Много обращений по дому»: одна запись на группу. */
async function takeRequests(db: PoolClient, orgId: string, list: repo.Alarmed[], facts: Facts, members: { id: string }[]): Promise<void> {
  const counts = members.flatMap((m) => openByJournal(facts.get(m.id)!).get('requests')?.theirs ?? []);
  const plain = counts.length ? await plainOf(db, list.map((t) => t.id)) : [];
  if (!plain.length) return;
  const [first] = list;
  if ((await requestsOf(db, first!.subject)).length) {
    await countRequests(db, orgId, first!.subject, plain, null);
    return;
  }
  const [foundAt, lastAt] = [Math.min(...counts.map((c) => c.first.getTime())), Math.max(...counts.map((c) => c.last.getTime()))];
  const reports = plain.map((taskId) => ({ taskId, source: 'system' as const }));
  await insertFormer(db, { orgId, kind: 'requests', news: newsOf(first!), reports, foundAt: new Date(foundAt), lastAt: new Date(lastAt) });
}

/** Люди позваны или должны быть, а ни в журнале, ни в записях о причине ничего нет: лишняя тревога лучше потерянной. */
async function takeUnknown(db: PoolClient, orgId: string, list: repo.Alarmed[], members: { id: string }[]): Promise<void> {
  if ((await repo.reportsOf(db, members.map((m) => m.id))).length) return;
  const kind = markOf(list.flatMap((t) => t.hazard ?? [])) as HazardKind | null;
  const named = kind ? list.filter((t) => t.hazard) : list;
  const at = new Date(Math.min(...named.map((t) => t.createdAt.getTime())));
  const reports = named.map((t) => ({ taskId: t.id, source: kind ? SOURCE[t.source] : ('system' as const) }));
  await insertFormer(db, { orgId, kind: kind ?? 'requests', news: newsOf(list[0]!), reports, foundAt: at, lastAt: at });
}

/** Перенести одну организацию. Повторный вызов ничего не меняет. */
export async function adoptDangers(db: PoolClient, orgId: string): Promise<void> {
  // Два ядра, запущенные разом, перенесли бы одно и то же дважды.
  await db.query(`select pg_advisory_xact_lock(hashtextextended('dangers-adopt:' || $1, 0))`, [orgId]);
  await endDecided(db);
  const list = await repo.alarmed(db);
  if (!list.length) return;
  const members = await repo.membersOf(db, [...new Set(list.map((t) => t.subject))]);
  const facts = await repo.factsOf(db, members.map((m) => m.id));
  const kept = await repo.reportsOf(db, list.map((t) => t.id));
  for (const t of list) await takeNamed(db, orgId, t, facts.get(t.id)!, kept.filter((r) => r.taskId === t.id));
  for (const subject of new Set(list.map((t) => t.subject))) {
    const own = list.filter((t) => t.subject === subject);
    const group = members.filter((m) => m.subject === subject);
    await takeRequests(db, orgId, own, facts, group);
    await takeUnknown(db, orgId, own, group);
  }
}

/** Что предыдущая версия сочла бы незаконченным в этих заявках. */
export async function openFormerly(db: Queryable, taskIds: string[]): Promise<Map<string, JournalKind[]>> {
  const facts = await repo.factsOf(db, taskIds);
  return new Map([...facts].map(([id, list]) => [id, [...openByJournal(list).keys()]]));
}

const adopted = new Set<string>();

/** Один раз за запуск ядра — раньше первой проверки сигналов: без записей об опасностях она сочла бы идущие аварии законченными. */
export async function adoptOnce(pool: pg.Pool, orgId: string): Promise<void> {
  if (adopted.has(orgId)) return;
  await withOrgRetry(pool, orgId, (db) => adoptDangers(db, orgId));
  adopted.add(orgId);
}

/** Все организации, при запуске. Сбой в одной не мешает остальным: её перенос повторит проверка сигналов. */
export async function adoptAll(pool: pg.Pool, onError: (err: unknown) => void): Promise<void> {
  for (const orgId of await organizationIds(pool)) await adoptOnce(pool, orgId).catch(onError);
}
