// Очередь входящих сообщений жителей: channel.events. Сообщение сначала записано, потом разобрано; слова стираются вместе с разбором.
// Время — по часам базы: разбирать могут и запрос бота, и фоновая проверка.
import type { Queryable } from '../../../db/pool.ts';

/** Столько раз ядро пробует разобрать сообщение само; дальше его читает человек. */
export const TRIES = 4;
/** Пауза после каждой неудачи, секунд. */
const PAUSES = '{5,15,40}';
/** Столько сообщение считается взятым в разбор. Ядро остановилось посреди разбора — вернёмся к нему не позже этого срока. */
const LEASE_SECONDS = 60;

/** Номер сообщения для людей и сигналов: свой у каждого события мессенджера и всегда один и тот же. */
export const ID = `md5(e.channel || ':' || e.event_id)::uuid`;
/** Порядок внутри разговора — как писал житель, а не как дошло. */
export const ORDER = 'coalesce(e.sent_at, e.received_at), e.received_at, e.event_id';
const COLS = `${ID} as id, e.channel, e.event_id as "eventId", e.chat_id as "chatId", e.payload, e.attempts::int as attempts, e.urgent, e.error`;

export type State = 'new' | 'held' | 'done' | 'stuck' | 'closed';
/** asked — разбирать нечего: житель сам попросил диспетчера прочитать. */
export type Reason = 'failed' | 'bad_form' | 'crashed' | 'asked';

export interface Incoming {
  id: string;
  channel: string;
  eventId: string;
  chatId: string;
  payload: unknown;
  attempts: number;
  urgent: boolean;
  /** Код прошлой неудачи: сигнал о ней мог уже уйти диспетчеру. */
  error: string | null;
}

export interface NewIncoming {
  channel: string;
  eventId: string;
  chatId: string | null;
  payload: unknown;
  sentAt: string | null;
  urgent: boolean;
  /** Форма ядру незнакома: разбирать нечего, сразу человеку. */
  badForm: boolean;
}

/** Записать сообщение; ответ — его номер. null — такое уже записано. */
export async function store(db: Queryable, orgId: string, m: NewIncoming): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>(
    `insert into channel.events as e (org_id, channel, event_id, received_at, chat_id, payload, sent_at, urgent, state, error, try_after)
     values ($1, $2, $3, clock_timestamp(), $4, $5, $6, $7, case when $8 then 'stuck' else 'new' end, case when $8 then 'bad_form' end, clock_timestamp())
     on conflict do nothing returning ${ID} as id`,
    [orgId, m.channel, m.eventId, m.chatId, JSON.stringify(m.payload), m.sentAt, m.urgent, m.badForm]);
  return rows[0]?.id ?? null;
}

/** Рассказ жителя, который он попросил передать диспетчеру: сразу человеку. */
export async function storeAsked(db: Queryable, orgId: string, m: Omit<NewIncoming, 'badForm'>): Promise<void> {
  await db.query(
    `insert into channel.events (org_id, channel, event_id, received_at, chat_id, payload, sent_at, urgent, state, error)
     values ($1, $2, $3, clock_timestamp(), $4, $5, $6, $7, 'stuck', 'asked')`,
    [orgId, m.channel, m.eventId, m.chatId, JSON.stringify(m.payload), m.sentAt, m.urgent]);
}

/** Событие домового чата: в очередь не кладём (слова соседей не храним), записан только номер. false — повтор. */
export async function storeSeen(db: Queryable, orgId: string, channel: string, eventId: string): Promise<boolean> {
  const { rowCount } = await db.query(`insert into channel.events (org_id, channel, event_id) values ($1, $2, $3) on conflict do nothing`, [orgId, channel, eventId]);
  return rowCount === 1;
}

/** Выбирать следующее сообщение одного разговора может только один: иначе «Отправить» разберут раньше слов. */
export async function lockChat(db: Queryable, orgId: string, channel: string, chatId: string): Promise<void> {
  await db.query(`select pg_advisory_xact_lock(hashtextextended($1, 47))`, [`${orgId}:${channel}:${chatId}`]);
}

/**
 * Что можно разбирать: самое давнее сообщение разговора. Оно ждёт повтора после неудачи — новое сообщение об опасности его не ждёт.
 * Что-то из разговора разбирается прямо сейчас (error пуст, время впереди) — ждут все.
 */
const READY = `select * from (
    select e.*, row_number() over chat as n, first_value(e.error) over chat as head,
      bool_or(e.error is null and e.try_after > clock_timestamp()) over chat as busy
    from channel.events e where e.state = 'new' and ($1::text is null or (e.channel = $1 and e.chat_id = $2))
    window chat as (partition by e.channel, e.chat_id order by ${ORDER} rows between unbounded preceding and unbounded following)) e
  where not e.busy and e.try_after <= clock_timestamp() and (e.n = 1 or (e.urgent and e.head is not null))`;

/** На этом сообщении ядро останавливалось раз за разом: дальше его читает человек, а разговор идёт. */
async function dropCrashed(db: Queryable, channel: string, chatId: string): Promise<void> {
  await db.query(
    `update channel.events set state = 'stuck', error = 'crashed', try_after = null
     where channel = $1 and chat_id = $2 and state = 'new' and error is null and attempts >= ${TRIES} and try_after <= clock_timestamp()`, [channel, chatId]);
}

/** Взять следующее сообщение разговора. Попытка записана вместе со взятием: остановка ядра посреди разбора её не отменит. Зовут под lockChat. */
export async function take(db: Queryable, channel: string, chatId: string): Promise<Incoming | null> {
  await dropCrashed(db, channel, chatId);
  const { rows } = await db.query<Incoming>(
    `with next as (select e.event_id from (${READY}) e order by e.n limit 1),
       free as (select e.event_id, e.error from channel.events e join next using (event_id) where e.channel = $1 and e.state = 'new' for update of e skip locked)
     update channel.events e set attempts = e.attempts + 1, error = null, try_after = clock_timestamp() + make_interval(secs => ${LEASE_SECONDS})
     from free where e.channel = $1 and e.event_id = free.event_id
     returning ${COLS.replace('e.error', 'free.error')}`, [channel, chatId]);
  return rows[0] ?? null;
}

/** Разговоры, где есть что разобрать: опасные первыми, потом те, кто ждёт дольше. */
export async function readyChats(db: Queryable, limit: number): Promise<{ channel: string; chatId: string }[]> {
  const { rows } = await db.query<{ channel: string; chatId: string }>(
    `select e.channel, e.chat_id as "chatId" from (${READY}) e group by 1, 2
     order by bool_or(e.urgent) desc, min(coalesce(e.sent_at, e.received_at)) limit $3`, [null, null, limit]);
  return rows;
}

/** Моё ли ещё сообщение: пока шёл прошлый разбор, срок мог выйти, и его взял другой. Строка занята до конца транзакции. */
export async function own(db: Queryable, m: Incoming): Promise<boolean> {
  const { rowCount } = await db.query(
    `select 1 from channel.events where channel = $1 and event_id = $2 and state = 'new' and attempts = $3 for update`, [m.channel, m.eventId, m.attempts]);
  return rowCount === 1;
}

/** Разобрано — слова стираются. held — они в разговоре и ждут, пока житель допишет. */
export async function settle(db: Queryable, m: Incoming, held: boolean): Promise<void> {
  await db.query(
    `update channel.events set state = case when $3 then 'held' else 'done' end, payload = case when $3 then payload end, try_after = null,
       attempts = case when $3 then 0 else attempts end where channel = $1 and event_id = $2`, [m.channel, m.eventId, held]);
}

/** Через сколько вернуться после неудачи номер n (выражение базы). */
export const pauseAfter = (n: string) => `clock_timestamp() + make_interval(secs => coalesce(('${PAUSES}'::int[])[${n}], 60))`;

/** Разобрать не вышло: повтор позже, а после последней попытки — человеку. told — житель об этом уже знает. */
export async function putOff(db: Queryable, m: Incoming, reason: Reason): Promise<{ stuck: boolean; told: boolean }> {
  const { rows } = await db.query<{ state: State }>(
    `update channel.events set error = $3, try_after = ${pauseAfter('attempts')}, state = case when $3 <> 'failed' or attempts >= ${TRIES} then 'stuck' else 'new' end
     where channel = $1 and event_id = $2 and state = 'new' and attempts = $4 returning state`, [m.channel, m.eventId, reason, m.attempts]);
  return { stuck: rows[0]?.state === 'stuck', told: m.attempts > TRIES };
}

/** Виновато не само сообщение, а слова перед ним или связь с базой: попытку ему не засчитываем. */
export async function wait(db: Queryable, m: Incoming): Promise<void> {
  await db.query(
    `update channel.events set attempts = attempts - 1, error = 'failed', try_after = clock_timestamp() + interval '5 seconds'
     where channel = $1 and event_id = $2 and state = 'new' and attempts = $3`, [m.channel, m.eventId, m.attempts]);
}

/**
 * Ядро запустилось. Разбор, который прервала остановка, продолжается сразу. То, что разобрать не вышло за последние сутки, пробуем ещё раз:
 * причину могли устранить вместе с новой версией. На чём ядро останавливалось, само больше не трогает. Что житель
 * просил передать человеку, — тоже.
 * Пустая причина у stuck — при возврате на прежнюю версию сообщение ушло диспетчеру файлом (infra, deploy/bin/queue-lib.sh): тоже только человеку.
 * Слов в разговоре уже нет, а запись о них осталась — их разобрала прежняя версия ядра, на которую возвращались. Ответ — их номера.
 */
export async function recover(db: Queryable): Promise<string[]> {
  await db.query(
    `update channel.events set try_after = clock_timestamp() where (channel, event_id) in (select channel, event_id from channel.events
       where state = 'new' and error is null and try_after > clock_timestamp() for update skip locked)`);
  await db.query(
    `update channel.events set state = 'new', attempts = ${TRIES}, try_after = clock_timestamp()
     where state = 'stuck' and error not in ('crashed', 'asked') and chat_id is not null and received_at > now() - interval '1 day'`);
  const { rows } = await db.query<{ id: string }>(
    `update channel.events e set state = 'done', payload = null, try_after = null where e.state = 'held' and not exists (select 1 from channel.dialogs d
       where d.channel = e.channel and d.chat_id = e.chat_id and (d.process_after is not null or cardinality(d.pending) > 0 or cardinality(d.pending_photos) > 0))
     returning ${ID} as id`);
  return rows.map((r) => r.id);
}

/** Номера разобранных нужны, только чтобы узнать повтор: три месяца спустя их уже никто не пришлёт. */
export async function forget(db: Queryable, days: number): Promise<number> {
  const { rowCount } = await db.query(
    `delete from channel.events where state in ('done', 'closed') and received_at < now() - make_interval(days => $1)`, [days]);
  return rowCount ?? 0;
}
