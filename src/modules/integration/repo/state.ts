// Состояние подключения: метки продолжения по потокам и последний сигнал агента.
import type { Queryable } from '../../../db/pool.ts';

export type Stream = 'units' | 'houses' | 'accounts' | 'debts' | 'calls' | 'payments' | 'receipts' | 'meters' | 'readings' | 'contacts';
export const STREAMS: Stream[] = ['units', 'houses', 'accounts', 'debts', 'calls', 'payments', 'receipts', 'meters', 'readings', 'contacts'];

/** Подключение бота жителей в списке подключений. */
const MESSENGER = 'messenger';

export async function saveStream(
  db: Queryable,
  s: { orgId: string; connector: string; stream: Stream; cursor: string | null; readAt: string; full: boolean },
): Promise<void> {
  await db.query(
    `insert into integration.stream_state (org_id, connector, stream, cursor, last_read_at, last_full_at)
     values ($1, $2, $3, $4, $5, case when $6 then $5::timestamptz end)
     on conflict (org_id, connector, stream) do update set
       cursor = coalesce(excluded.cursor, stream_state.cursor),
       last_read_at = case when stream_state.last_read_at > now() then excluded.last_read_at
         else greatest(stream_state.last_read_at, excluded.last_read_at) end,
       last_full_at = coalesce(excluded.last_full_at, stream_state.last_full_at)`,
    [s.orgId, s.connector, s.stream, s.cursor, s.readAt, s.full],
  );
}

export interface HeartbeatRow {
  orgId: string;
  connector: string;
  agentVersion: string;
  queryVersion: string | null;
  sourceReachable: boolean;
  queueLength: number;
  lastError: { code: string; at: string } | null;
}

export async function saveHeartbeat(db: Queryable, h: HeartbeatRow): Promise<void> {
  await db.query(
    `insert into integration.connectors (org_id, connector, agent_version, query_version, source_reachable,
       queue_length, last_error, last_heartbeat_at)
     values ($1, $2, $3, $4, $5, $6, $7, now())
     on conflict (org_id, connector) do update set agent_version = excluded.agent_version,
       query_version = excluded.query_version, source_reachable = excluded.source_reachable,
       queue_length = excluded.queue_length, last_error = excluded.last_error, last_heartbeat_at = now()`,
    [h.orgId, h.connector, h.agentVersion, h.queryVersion, h.sourceReachable, h.queueLength, h.lastError],
  );
}

/**
 * Бот жителей отдельного сигнала не шлёт: он и так каждые полминуты приходит за сообщениями. hears — доходят ли до него сообщения жителей.
 * Под нагрузкой бот приходит чаще раза в секунду, поэтому без новостей строку не переписываем.
 */
export async function saveBotSeen(db: Queryable, orgId: string, hears: boolean): Promise<void> {
  await db.query(
    `insert into integration.connectors as c (org_id, connector, source_reachable, last_heartbeat_at) values ($1, '${MESSENGER}', $2, now())
     on conflict (org_id, connector) do update set source_reachable = excluded.source_reachable, last_heartbeat_at = now()
     where c.last_heartbeat_at not between now() - interval '30 seconds' and now() or c.source_reachable is distinct from excluded.source_reachable`,
    [orgId, hears],
  );
}

export interface StreamRow {
  stream: Stream;
  cursor: string | null;
  lastReadAt: string | null;
  lastFullAt: string | null;
}

export async function readState(db: Queryable, connector: string) {
  const streams = await db.query<StreamRow>(
    `select s.stream, st.cursor, st.last_read_at as "lastReadAt", st.last_full_at as "lastFullAt"
     from unnest($2::text[]) with ordinality as s(stream, n)
     left join integration.stream_state st on st.connector = $1 and st.stream = s.stream
     order by s.n`,
    [connector, STREAMS],
  );
  const hb = await db.query<{ at: string }>(
    `select last_heartbeat_at as at from integration.connectors where connector = $1`,
    [connector],
  );
  return { connector, lastHeartbeatAt: hb.rows[0]?.at ?? null, streams: streams.rows };
}

const STALE_MINUTES = 15;
/** Бот приходит каждые полминуты, а не раз в пять минут, как агент: его пропажу видно раньше. */
const BOT_STALE_MINUTES = 5;

/**
 * Свежесть данных по всем подключениям организации — для людей, без меток продолжения и ошибок. Агент на связи — ещё не значит, что
 * звонки доходят: ядро могло не принимать пачки или агент их не читал. Поэтому молчание потока звонков — такая же остановка. Агент
 * присылает пачку после каждого чтения, даже если никто не звонил. Так же и бот: он может приходить за сообщениями, а сам жителей не слышать.
 */
export async function readStatus(db: Queryable) {
  const { rows } = await db.query<{
    connector: string; lastHeartbeatAt: string | null; sourceReachable: boolean | null; stale: boolean;
    streams: { stream: Stream; lastReadAt: string | null }[];
  }>(
    `select c.connector, c.last_heartbeat_at as "lastHeartbeatAt", c.source_reachable as "sourceReachable",
       (c.last_heartbeat_at is null or c.last_heartbeat_at < now() - make_interval(mins => case c.connector when '${MESSENGER}' then $2::int else $1::int end)
         or not c.source_reachable
         or exists (select 1 from integration.stream_state s where s.connector = c.connector and s.stream = 'calls'
           and s.last_read_at < now() - make_interval(mins => $1))) as stale,
       coalesce((select json_agg(json_build_object('stream', s.stream, 'lastReadAt', s.last_read_at) order by s.stream)
         from integration.stream_state s where s.connector = c.connector), '[]') as streams
     from integration.connectors c order by c.connector`,
    [STALE_MINUTES, BOT_STALE_MINUTES],
  );
  return { items: rows };
}
