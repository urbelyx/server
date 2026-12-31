import type { Queryable } from '../../../db/pool.ts';
import type { Draft } from '../service/types.ts';

/**
 * Разговоры, где заявка об опасности уже у диспетчера, житель не отвечает на вопрос бота дольше waitMs, и в заявке об этом не сказано.
 * Номер заявки — в черновике разговора; сравниваем как текст, чтобы испорченное состояние одного не сломало проверку всех.
 * Дольше суток бот ответа не ждёт (talk.ts); три дня — с запасом на простой самого ядра.
 */
export async function silentDialogs(db: Queryable, waitMs: number, limit: number): Promise<{ id: string; taskId: string }[]> {
  const { rows } = await db.query<{ id: string; taskId: string }>(
    `select d.id, l.task_id as "taskId" from channel.dialogs d join channel.task_links l
       on l.resident_id = d.resident_id and l.channel = d.channel and l.chat_id = d.chat_id and l.number::text = d.state->'draft'->>'number'
     where d.updated_at < now() - make_interval(secs => $1::float / 1000) and d.updated_at > now() - interval '3 days'
       and d.process_after is null and d.state->'draft'->>'silent' is null
     order by d.updated_at limit $2 for update of d skip locked`, [waitMs, limit]);
  return rows;
}

export async function markSilent(db: Queryable, id: string): Promise<void> {
  await db.query(`update channel.dialogs set state = jsonb_set(state, '{draft,silent}', 'true') where id = $1`, [id]);
}

/**
 * Брошенные обычные заявки: житель что-то рассказал и молчит дольше waitMs, а напоминания ещё не было. Только днём по часам организации.
 * Три дня — чтобы дождался утра понедельника тот, кто начал в пятницу вечером; о более давнем напоминать поздно.
 */
export async function abandonedDrafts(db: Queryable, waitMs: number, timeZone: string, limit: number): Promise<{ id: string; channel: string; chatId: string; draft: Draft }[]> {
  const { rows } = await db.query<{ id: string; channel: string; chatId: string; draft: Draft }>(
    `select d.id, d.channel, d.chat_id as "chatId", d.state->'draft' as draft from channel.dialogs d
     where d.updated_at < now() - make_interval(secs => $1::float / 1000) and d.updated_at > now() - interval '3 days'
       and extract(hour from now() at time zone $2) between 8 and 21
       and d.process_after is null and jsonb_typeof(d.state->'draft') = 'object'
       and d.state->'draft'->>'number' is null and d.state->'draft'->>'reminded' is null
       and (jsonb_typeof(d.state->'draft'->'problem') = 'string' or jsonb_typeof(d.state->'draft'->'house') = 'object' or d.state->'draft'->'photos'->>0 is not null)
     order by d.updated_at limit $3 for update of d skip locked`, [waitMs, timeZone, limit]);
  return rows;
}

export async function markReminded(db: Queryable, id: string): Promise<void> {
  await db.query(`update channel.dialogs set state = jsonb_set(state, '{draft,reminded}', 'true') where id = $1`, [id]);
}
