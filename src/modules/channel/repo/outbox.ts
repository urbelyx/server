import type { Queryable } from '../../../db/pool.ts';
import type { Reply } from '../service/types.ts';
import { IN_DANGER } from './dialogs.ts';

export interface OutgoingRow {
  id: string;
  channel: string;
  chatId: string;
  text: string;
  buttons: Reply['buttons'];
  /** Строка ISO 8601: драйвер pg отдаёт timestamptz как Date, здесь он переводится в строку договора. */
  createdAt: string;
}
type DbRow = Omit<OutgoingRow, 'createdAt'> & { createdAt: Date };

const LEASE = '2 minutes';
/** Пауза растёт на 5 секунд с каждой попыткой, но не больше двух минут, поэтому 250 попыток — это около восьми часов. */
const MAX_ATTEMPTS = 250;

/** taskId — сообщение о заявке: в списке неотправленных показывается её номер. */
export async function enqueue(
  db: Queryable, orgId: string, channel: string, chatId: string, replies: Reply[], taskId: string | null = null,
): Promise<void> {
  for (const r of replies) {
    await db.query(`insert into channel.outbox (org_id, channel, chat_id, text, buttons, task_id) values ($1, $2, $3, $4, $5, $6)`, [
      orgId, channel, chatId, r.text.slice(0, 4000), JSON.stringify(r.buttons), taskId,
    ]);
  }
}

/**
 * Выдать сообщения к отправке: по каждому диалогу только самое раннее неотправленное, и только если
 * раньше него нет выданного и не подтверждённого (порядок в диалоге строго сохраняется).
 * Диалоги, где житель назвал опасность, — первыми: при наплыве обычные ответы ждут минутами.
 */
export async function lease(db: Queryable, limit: number): Promise<OutgoingRow[]> {
  const { rows } = await db.query<DbRow>(
    `with heads as (
       select distinct on (chat_id) id, org_id, channel, chat_id from channel.outbox where sent_at is null and failed_at is null order by chat_id, created_at, id
     ), queue as (
       select h.id, ${IN_DANGER} as danger from heads h
       left join channel.dialogs d on d.org_id = h.org_id and d.channel = h.channel and d.chat_id = h.chat_id
     ), picked as (
       -- Условия — по самой строке o, а не по снимку heads: при одновременной выдаче база перепроверяет их
       -- на свежей версии строки, и уже выданное другим запросом сообщение второй раз не выдаётся.
       select o.id, q.danger from channel.outbox o join queue q on q.id = o.id
       where o.sent_at is null and o.failed_at is null and (o.leased_until is null or o.leased_until < clock_timestamp())
       order by q.danger desc, o.created_at limit $1 for update of o skip locked
     ), leased as (
       update channel.outbox o set leased_until = clock_timestamp() + interval '${LEASE}', attempts = attempts + 1
       from picked where o.id = picked.id
       returning o.id, o.channel, o.chat_id, o.text, o.buttons, o.created_at, picked.danger
     )
     select id, channel, chat_id as "chatId", text, buttons, created_at as "createdAt" from leased order by danger desc, created_at, id`,
    [limit],
  );
  // Порядок задаёт база (order by выше); здесь только перевод даты в строку.
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}

/**
 * Результат отправки. Временный отказ (MAX или наш интернет недоступны, тогда не уходит никому) — выдать снова позже, и так около восьми
 * часов. Дальше, а при окончательном отказе сразу, сообщение видит сотрудник в «Неотправленных».
 */
export async function settle(db: Queryable, id: string, ok: boolean, error: string | null, retry: boolean): Promise<boolean> {
  const { rowCount } = await db.query(
    `update channel.outbox set
       sent_at = case when $2 then clock_timestamp() end,
       failed_at = case when not $2 and (not $4 or attempts >= ${MAX_ATTEMPTS}) then clock_timestamp() end,
       leased_until = case when not $2 and $4 then clock_timestamp() + make_interval(secs => least(120, 5 * attempts)) else leased_until end,
       error = $3
     where id = $1 and sent_at is null and failed_at is null`,
    [id, ok, error?.slice(0, 200) ?? null, retry],
  );
  return (rowCount ?? 0) > 0;
}
