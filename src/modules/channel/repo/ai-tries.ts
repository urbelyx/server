// Последние обращения к ИИ-сервису: разбор слов жителей (channel.ai_requests), домовые чаты (channel.house_chat_batches), подсказки (channel.ai_calls).
import type { Queryable } from '../../../db/pool.ts';

/** Почему обращение не удалось; null — сервис ответил вовремя (пусть и не по форме). */
export type TryProblem = 'quota' | 'auth' | 'refused' | 'network' | 'helper' | null;

/** Устаревшие без ответа (житель дописал) не считаются. Ответ без ошибки, но после срока — сервис не успевает. */
const TRIES = `
  select coalesce(answered_at, deadline_at) as at,
    case when error in ('bad_label', 'bad_answer', 'bad_response') then null
      when error = 'quota' then 'quota' when error = 'auth' then 'auth' when error = 'bad_request' then 'refused'
      when error is not null then 'network'
      when status in ('answered', 'stale') then null
      when not replied then 'helper'
      else 'network' end as problem
  from (
    select status, error, answered_at, deadline_at, created_at, answered_at is not null as replied from channel.ai_requests
      where answered_at is not null or (status in ('waiting', 'taken', 'late') and deadline_at < clock_timestamp())
    union all
    select status, error, answered_at, deadline_at, created_at, model is not null from channel.house_chat_batches
      where status in ('answered', 'failed', 'late')
    union all
    select 'answered', error, at, at, at, true from channel.ai_calls where purpose = 'task'
  ) x where created_at > now() - interval '30 days'`;

export interface Tries {
  /** Последние обращения, новые первыми. */
  last: TryProblem[];
  lastAt: Date | null;
  /** Первая неудача после последнего ответа. */
  failingSince: Date | null;
}

export async function lastTries(db: Queryable, count: number): Promise<Tries> {
  const { rows } = await db.query<Tries>(
    `with t as (${TRIES})
     select coalesce((select json_agg(l.problem order by l.at desc) from (select * from t order by at desc limit $1) l), '[]') as last,
       (select max(at) from t) as "lastAt",
       (select min(at) from t where problem is not null and at > coalesce((select max(at) from t where problem is null), '-infinity')) as "failingSince"`,
    [count]);
  return rows[0]!;
}
