// Неразобранные сообщения жителей: слова, которые бот ещё держит в разговоре, и то, что ядро отдало человеку.
import type { Queryable } from '../../../db/pool.ts';
import { ID, ORDER, pauseAfter, TRIES, type Reason, type State } from './incoming.ts';

type Chat = { channel: string; chatId: string };

/** Слова из разговора разобраны, их тексты стираются. Возвращает номера тех, о которых мог быть сигнал. */
export async function releaseWords(db: Queryable, c: Chat): Promise<string[]> {
  const { rows } = await db.query<{ id: string; error: string | null }>(
    `update channel.events e set state = 'done', payload = null, try_after = null
     where e.channel = $1 and e.chat_id = $2 and e.state = 'held' returning ${ID} as id, e.error`, [c.channel, c.chatId]);
  return rows.filter((r) => r.error !== null).map((r) => r.id);
}

/**
 * Слова остались от прежней версии ядра: она хранила их только в разговоре. Без своей записи человек бы их не увидел.
 * Номер события — по разговору и времени его последнего изменения: второй раз те же слова не запишутся.
 */
async function adoptWords(db: Queryable, orgId: string, dialogId: string): Promise<void> {
  await db.query(
    `insert into channel.events (org_id, channel, event_id, received_at, chat_id, sent_at, state, payload)
     select $1, d.channel, 'dialog:' || d.id || ':' || extract(epoch from d.updated_at), clock_timestamp(), d.chat_id, d.updated_at, 'held',
       jsonb_build_object('kind', 'message', 'text', array_to_string(d.pending, E'\\n'), 'sender', jsonb_build_object('id', r.external_id), 'attachments',
         (select coalesce(jsonb_agg(jsonb_build_object('kind', 'image', 'fileId', p)), '[]'::jsonb) from unnest(d.pending_photos) p))
     from channel.dialogs d join channel.residents r on r.id = d.resident_id where d.id = $2 and (cardinality(d.pending) > 0 or cardinality(d.pending_photos) > 0)
       and not exists (select 1 from channel.events e where e.channel = d.channel and e.chat_id = d.chat_id and e.state = 'held')
     on conflict do nothing`, [orgId, dialogId]);
}

/**
 * Слова из разговора разобрать не вышло: повтор позже, а после последней попытки все они уходят человеку, и разговор идёт дальше без них.
 * urgent — в них опасность. Ответ — куда писать жителю, если слова ушли человеку; null — попробуем ещё.
 */
export async function putOffWords(db: Queryable, orgId: string, dialogId: string, urgent: boolean): Promise<Chat | null> {
  const { rows } = await db.query<Chat>(`select channel, chat_id as "chatId" from channel.dialogs where id = $1 for update`, [dialogId]);
  const chat = rows[0];
  if (!chat) return null;
  await adoptWords(db, orgId, dialogId);
  const tried = await db.query<{ attempts: number }>(
    `update channel.events set attempts = attempts + 1, error = 'failed', urgent = urgent or $3
     where channel = $1 and chat_id = $2 and state = 'held' returning attempts::int as attempts`, [chat.channel, chat.chatId, urgent]);
  const attempts = Math.max(0, ...tried.rows.map((r) => r.attempts));
  if (attempts > 0 && attempts < TRIES) {
    await db.query(`update channel.dialogs set process_after = ${pauseAfter('$2::int')} where id = $1`, [dialogId, attempts]);
    return null;
  }
  await db.query(`update channel.events set state = 'stuck' where channel = $1 and chat_id = $2 and state = 'held'`, [chat.channel, chat.chatId]);
  await db.query(`update channel.dialogs set pending = '{}', pending_photos = '{}', process_after = null where id = $1`, [dialogId]);
  return attempts > 0 ? chat : null;
}

/** Уже дело человека: попытки кончились либо в словах опасность, и хотя бы одна не удалась. */
const FOR_PEOPLE = `(e.state = 'stuck' or (e.state in ('new', 'held') and e.urgent and e.error is not null))`;

/** О каких сообщениях сигнала ещё нет. Об опасных — о каждом; об остальных разом не больше limit, иначе сбой настройки завалит диспетчера. */
export async function unannounced(db: Queryable, limit: number): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `with mine as (select ${ID} as id, e.urgent, ${ORDER} as at from channel.events e where ${FOR_PEOPLE}),
       open as (select subject_id from core.signals where kind = 'unparsed' and ended_at is null),
       fresh as (select m.*, row_number() over (partition by m.urgent order by m.at) as n from (select id, urgent, at from mine) m
         where m.id not in (select subject_id from open))
     select id from fresh where urgent or n <= $1 - (select count(*) from open join mine on mine.id = open.subject_id where not mine.urgent)
     order by urgent desc, n limit 100`, [limit]);
  return rows.map((r) => r.id);
}

export interface UnparsedRow {
  id: string;
  channel: string;
  eventId: string;
  chatId: string | null;
  receivedAt: Date;
  sentAt: Date | null;
  payload: Record<string, unknown>;
  urgent: boolean;
  attempts: number;
  reason: Reason;
  state: State;
  residentId: string | null;
  residentName: string | null;
  phone: string | null;
}

const VIEW = `select ${ID} as id, e.channel, e.event_id as "eventId", e.chat_id as "chatId", e.received_at as "receivedAt", e.sent_at as "sentAt", e.payload,
    e.urgent, e.attempts::int as attempts, coalesce(e.error, 'failed') as reason, e.state, r.id as "residentId", r.name as "residentName", r.phone
  from channel.events e left join channel.residents r on r.channel = e.channel and r.external_id = e.payload->'sender'->>'id'`;

/** Опасные первыми, потом те, что ждут дольше. */
export async function listUnparsed(db: Queryable, limit: number): Promise<UnparsedRow[]> {
  const { rows } = await db.query<UnparsedRow>(`${VIEW} where e.state in ('new', 'held', 'stuck') and ${FOR_PEOPLE} order by e.urgent desc, ${ORDER} limit $1`, [limit]);
  return rows;
}

/** Сколько ещё не разобрано и человеку не отдано. */
export async function waiting(db: Queryable): Promise<{ count: number; oldestAt: string | null }> {
  const { rows } = await db.query<{ count: number; oldestAt: Date | null }>(
    `select count(*)::int as count, min(e.received_at) as "oldestAt" from channel.events e where e.state in ('new', 'held') and not ${FOR_PEOPLE}`);
  return { count: rows[0]!.count, oldestAt: rows[0]!.oldestAt?.toISOString() ?? null };
}

export async function findUnparsed(db: Queryable, id: string): Promise<UnparsedRow | null> {
  const { rows } = await db.query<UnparsedRow>(`${VIEW} where e.state in ('new', 'held', 'stuck') and ${ID} = $1`, [id]);
  return rows[0] ?? null;
}

/** Сообщение, которое закрывает человек, под блокировкой. Разбирается прямо сейчас — ждём, чем кончится. */
export async function lockUnparsed(db: Queryable, id: string): Promise<UnparsedRow | null> {
  const { rows } = await db.query<UnparsedRow>(`${VIEW} where e.state in ('new', 'held', 'stuck') and ${ID} = $1 for update of e`, [id]);
  return rows[0] ?? null;
}

/** Было ли такое сообщение: разобрано или закрыто раньше. */
export async function wasThere(db: Queryable, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`select 1 from channel.events e where ${ID} = $1 limit 1`, [id]);
  return (rowCount ?? 0) > 0;
}

export async function closeMessage(db: Queryable, m: UnparsedRow, by: string): Promise<void> {
  await db.query(
    `update channel.events set state = 'closed', payload = null, try_after = null, closed_by = $3, closed_at = clock_timestamp()
     where channel = $1 and event_id = $2`, [m.channel, m.eventId, by]);
}

/** Слова прочитал человек — из разговора они уходят, остальные ждут разбора дальше. Зовут под lockChatDialog. */
export async function dropWords(db: Queryable, m: { channel: string; chatId: string; eventId: string }): Promise<void> {
  await db.query(
    `update channel.dialogs d set pending = w.words, process_after = case when w.left > 0 then d.process_after end,
       pending_photos = array(select p from unnest(d.pending_photos) p where p not in (select f.id from channel.photos f where f.channel = $1 and f.event_id = $3))
     from (select count(*) as left, coalesce(array_agg(left(e.payload->>'text', 4000) order by ${ORDER}) filter (where trim(e.payload->>'text') <> ''), '{}') as words
       from channel.events e where e.channel = $1 and e.chat_id = $2 and e.state = 'held') w
     where d.channel = $1 and d.chat_id = $2`, [m.channel, m.chatId, m.eventId]);
}

/** Разговор занимают раньше слов из него: в том же порядке, что и разбор после паузы. */
export async function lockChatDialog(db: Queryable, c: Chat): Promise<void> {
  await db.query(`select 1 from channel.dialogs where channel = $1 and chat_id = $2 for update`, [c.channel, c.chatId]);
}
