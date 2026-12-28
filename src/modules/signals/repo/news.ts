// Что нового названо в аварии: кого звать снова и на какой повтор никто не ответил.
import type { Queryable } from '../../../db/pool.ts';
import { LIVE_HELD, SUBJECT, type News } from '../../dangers/index.ts';
import { PROGRESS } from './sweep.ts';

/**
 * Забрать то, о чём люди ещё не знают; вызывать там же, где записывается, кого позвали. Опасность, занятая новым сообщением,
 * подождёт следующего прохода: это секунды.
 */
export async function takeNews(db: Queryable, subjectId: string): Promise<News | null> {
  const { rows } = await db.query<{ id: string; untold: News }>(
    `select d.id, d.untold from core.dangers d where d.ended_at is null and d.untold is not null
       and d.id in (select h.id from ${LIVE_HELD} where ${SUBJECT} = $1) order by d.id for update of d skip locked`, [subjectId]);
  if (!rows.length) return null;
  await db.query(`update core.dangers set untold = null where id = any($1::uuid[])`, [rows.map((r) => r.id)]);
  return rows.some((r) => r.untold === 'alert') ? 'alert' : 'repeat';
}

/** С какого времени повторное сообщение ждёт ответа делом; null — такого нет. */
export async function unansweredSince(db: Queryable, subjectId: string): Promise<Date | null> {
  const { rows } = await db.query<{ at: Date | null }>(`select min(h.repeat_at) as at from ${LIVE_HELD} where ${SUBJECT} = $1`, [subjectId]);
  return rows[0]!.at;
}

/** Ответ делом — любое действие сотрудника по этим заявкам или решение по самой аварии. */
const HANDS_ON = [...PROGRESS, 'tasks.signal_accepted', 'tasks.emergency_confirmed', 'tasks.danger_resolved', 'tasks.danger_dismissed',
  'tasks.dangers_merged', 'tasks.danger_split'];

export async function lastHandsOn(db: Queryable, subjectId: string, since: Date): Promise<Date | null> {
  const { rows } = await db.query<{ at: Date | null }>(
    `select max(j.created_at) as at from (select distinct t.id::text as id from ${LIVE_HELD} where ${SUBJECT} = $1 offset 0) x
       join audit.journal j on j.object_type = 'task' and j.object_id = x.id and j.action = any($2::text[]) and j.created_at > $3
       join core.people p on p.id = j.actor_id`, [subjectId, HANDS_ON, since.toISOString()]);
  return rows[0]!.at;
}

/** Сотрудник ответил делом в это время: ждут ответа только более поздние сообщения. */
export async function answered(db: Queryable, subjectId: string, at: Date): Promise<void> {
  await db.query(
    `update core.dangers d set repeat_at = case when d.last_at > $2 then d.last_at end where d.ended_at is null and d.repeat_at <= $2
       and d.id in (select h.id from ${LIVE_HELD} where ${SUBJECT} = $1)`, [subjectId, at.toISOString()]);
}

/** Раунды этих сигналов, которыми сообщали новое тем, кого уже звали: «сигнал:раунд». По журналу самого сигнала. */
export async function newsRounds(db: Queryable, signalIds: string[]): Promise<Set<string>> {
  if (!signalIds.length) return new Set();
  const { rows } = await db.query<{ id: string; round: number }>(
    `select object_id as id, (details->>'round')::int as round from audit.journal
     where object_type = 'signal' and object_id = any($1::text[]) and details->'news' = 'true'::jsonb`, [signalIds]);
  return new Set(rows.map((r) => `${r.id}:${r.round}`));
}
