// Опасности и обращения о них. Строки не удаляются: законченная хранит, кто и на каком основании её снял.
import { randomUUID } from 'node:crypto';
import type { Queryable } from '../../../db/pool.ts';
import type { DangerPlace, HazardKind } from '../../hazard/index.ts';

/** requests — много обращений по дому без признака опасности в словах. */
export type DangerCode = HazardKind | 'requests';
/** Кто назвал: житель, звонок из СТЭК, сотрудник, отчёт исполнителя, помощник (ИИ), само ядро. */
export type Source = 'resident' | 'call' | 'staff' | 'report' | 'assistant' | 'system';
/** Что ещё не сообщено: alert — позвать всех, repeat — сказать принявшему. */
export type News = 'alert' | 'repeat';
export type EndedHow = 'resolved' | 'dismissed' | 'merged' | 'closed';

export interface OpenDanger {
  id: string;
  kind: DangerCode;
  /** Обращения этой заявки о ней; несколько — если человек объединил опасности в разных местах. */
  reports: { id: string; place: DangerPlace | null }[];
}

const PLACE = (r: string) => `case when num_nonnulls(${r}.entrance, ${r}.floor, ${r}.premise, ${r}.spot) > 0
  then json_build_object('entrance', ${r}.entrance, 'floor', ${r}.floor, 'premise', ${r}.premise, 'spot', ${r}.spot) end`;
export { PLACE as PLACE_JSON };

/** Незаконченные опасности заявки, от самой давней. Строку заявки занимает вызывающий: новые обращения о ней идут по одному. */
export async function openOf(db: Queryable, taskId: string): Promise<OpenDanger[]> {
  const { rows } = await db.query<OpenDanger>(
    `select d.id, d.kind, json_agg(json_build_object('id', r.id, 'place', ${PLACE('r')}) order by r.first_at, r.id) as reports
     from core.danger_reports r join core.dangers d on d.id = r.danger_id and d.ended_at is null
     where r.task_id = $1 and r.left_at is null group by d.id order by d.found_at, d.id`, [taskId]);
  return rows;
}

export interface NewDanger {
  orgId: string;
  kind: DangerCode;
  news: News | null;
  /** Кто сообщил и где. */
  reports: { taskId: string; source: Source; place?: DangerPlace | null }[];
}

/** Новая запись: номер опасности и её обращений — в том же порядке, что reports. */
export async function insertDanger(db: Queryable, d: NewDanger): Promise<{ id: string; reportIds: string[] }> {
  const { rows } = await db.query<{ id: string; reportIds: string[] }>(
    `with n as materialized (select clock_timestamp() as at),
     d as (insert into core.dangers (org_id, kind, untold, found_at, last_at, alert_at) select $1::uuid, $2, $3, at, at, at from n returning id, org_id, found_at),
     r as (insert into core.danger_reports (id, org_id, danger_id, task_id, source, entrance, floor, premise, spot, first_at, last_at)
       select x.id, d.org_id, d.id, x.task, x.source, x.entrance, x.floor, x.premise, x.spot, d.found_at, d.found_at
       from d, unnest($4::uuid[], $5::uuid[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[]) x(id, task, source, entrance, floor, premise, spot))
     select id, $4::uuid[] as "reportIds" from d`,
    [d.orgId, d.kind, d.news, d.reports.map(() => randomUUID()), d.reports.map((r) => r.taskId), d.reports.map((r) => r.source),
      ...(['entrance', 'floor', 'premise', 'spot'] as const).map((f) => d.reports.map((r) => r.place?.[f] ?? null))]);
  return rows[0]!;
}

/** Ещё одно обращение о той же опасности. */
export async function addReport(db: Queryable, orgId: string, dangerId: string, taskId: string, source: Source): Promise<void> {
  await db.query(`insert into core.danger_reports (org_id, danger_id, task_id, source) values ($1, $2, $3, $4)`, [orgId, dangerId, taskId, source]);
}

/**
 * О ней сказали снова. alert — стало хуже: зовём всех. repeat — то же самое: узнает принявший, а с waits — ещё и ждём, что он ответит делом
 * (первое неотвеченное обращение отсчёт начинает, следующие его не сдвигают). null — сообщать некому и незачем.
 */
export async function touch(db: Queryable, ids: string[], news: News | null, waits = true): Promise<void> {
  if (!ids.length) return;
  await db.query(
    `update core.dangers set last_at = greatest(last_at, clock_timestamp()),
       untold = case when $2::text = 'alert' or untold = 'alert' then 'alert' else coalesce($2::text, untold) end,
       alert_at = case when $2::text = 'alert' then clock_timestamp() else alert_at end,
       repeat_at = case when $2::text = 'alert' then null when $2::text = 'repeat' and $3 then coalesce(repeat_at, clock_timestamp()) else repeat_at end
     where id = any($1::uuid[]) and ended_at is null`, [ids, news, waits]);
}

/** О новой опасности людям уже известно: она из обращения о том, чем уже занимаются. null — сообщать не о чем. */
export async function hush(db: Queryable, ids: string[], news: 'repeat' | null): Promise<void> {
  if (!ids.length) return;
  await db.query(
    `update core.dangers set untold = $2, repeat_at = case when $2::text is not null then last_at end where id = any($1::uuid[]) and ended_at is null`, [ids, news]);
}

/** Место уточнили, а время последнего обращения сдвинулось. */
export async function saidAgain(db: Queryable, reportId: string, place: DangerPlace | null): Promise<void> {
  await db.query(
    `update core.danger_reports set last_at = greatest(last_at, clock_timestamp()), entrance = $2, floor = $3, premise = $4, spot = $5 where id = $1`,
    [reportId, place?.entrance ?? null, place?.floor ?? null, place?.premise ?? null, place?.spot ?? null]);
}

export interface End {
  how: EndedHow;
  /** null — само ядро. */
  by: string | null;
  basis: string;
  into?: string;
}

/** Закончить. Уже законченные не трогаются: прежнее основание остаётся. */
export async function endDangers(db: Queryable, ids: string[], e: End): Promise<void> {
  if (!ids.length) return;
  await db.query(
    `update core.dangers set ended_at = greatest(last_at, clock_timestamp()), ended_how = $2, ended_by = $3, basis = $4, merged_into = $5, untold = null, repeat_at = null
     where id = any($1::uuid[]) and ended_at is null`, [ids, e.how, e.by, e.basis.trim().slice(0, 1000), e.into ?? null]);
}
