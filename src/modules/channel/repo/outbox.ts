import type { Queryable } from '../../../db/pool.ts';
import type { Reply } from '../service/types.ts';

export interface OutgoingRow {
  id: string;
  channel: string;
  chatId: string;
  text: string;
  buttons: Reply['buttons'];
  createdAt: string;
}

const LEASE = '2 minutes';
const MAX_ATTEMPTS = 5;

export async function enqueue(db: Queryable, orgId: string, channel: string, chatId: string, replies: Reply[]): Promise<void> {
  for (const r of replies) {
    await db.query(`insert into channel.outbox (org_id, channel, chat_id, text, buttons) values ($1, $2, $3, $4, $5)`, [
      orgId, channel, chatId, r.text.slice(0, 4000), JSON.stringify(r.buttons),
    ]);
  }
}

/**
 * Выдать сообщения к отправке: по каждому диалогу только самое раннее неотправленное, и только если
 * раньше него нет выданного и не подтверждённого (порядок в диалоге строго сохраняется).
 */
export async function lease(db: Queryable, limit: number): Promise<OutgoingRow[]> {
  const { rows } = await db.query<OutgoingRow>(
    `with heads as (
       select distinct on (chat_id) id, leased_until from channel.outbox
       where sent_at is null and failed_at is null order by chat_id, created_at, id
     ), picked as (
       select o.id from channel.outbox o join heads h on h.id = o.id
       where h.leased_until is null or h.leased_until < clock_timestamp()
       order by o.created_at limit $1 for update of o skip locked
     )
     update channel.outbox o set leased_until = clock_timestamp() + interval '${LEASE}', attempts = attempts + 1
     from picked where o.id = picked.id
     returning o.id, o.channel, o.chat_id as "chatId", o.text, o.buttons, o.created_at as "createdAt"`,
    [limit],
  );
  return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Результат отправки. Временный отказ — выдать снова позже; после 5 попыток или постоянного отказа — сообщение снято. */
export async function settle(db: Queryable, id: string, ok: boolean, error: string | null, retry: boolean): Promise<boolean> {
  const { rowCount } = await db.query(
    `update channel.outbox set
       sent_at = case when $2 then clock_timestamp() end,
       failed_at = case when not $2 and (not $4 or attempts >= ${MAX_ATTEMPTS}) then clock_timestamp() end,
       leased_until = case when not $2 and $4 then clock_timestamp() + make_interval(secs => 5 * attempts) else leased_until end,
       error = $3
     where id = $1 and sent_at is null and failed_at is null`,
    [id, ok, error?.slice(0, 200) ?? null, retry],
  );
  return (rowCount ?? 0) > 0;
}
