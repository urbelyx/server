// Домовые чаты (channel.house_chats): какой чат какого дома. Любое изменение по чату — под блокировкой его строки:
// новые сообщения, выдача пачки, ответ помощника и смена дома идут по очереди.
import type { Queryable } from '../../../db/pool.ts';

export interface HouseChatRow {
  id: string;
  channel: string;
  chatId: string;
  title: string | null;
  houseId: string | null;
  hidden: boolean;
  botPresent: boolean;
  salt: string;
  urgent: boolean;
  attempts: number;
  lastMessageAt: Date | null;
}

const COLS = `id, channel, chat_id as "chatId", title, house_id as "houseId", hidden, bot_present as "botPresent", salt, urgent, attempts,
  last_message_at as "lastMessageAt"`;

/** Записать чат (или обновить название и присутствие бота) и заблокировать его. */
export async function touchChat(
  db: Queryable, orgId: string, c: { channel: string; chatId: string; title: string | null; botPresent: boolean; messageAt: string | null },
): Promise<HouseChatRow> {
  const { rows } = await db.query<HouseChatRow>(
    `insert into channel.house_chats as c (org_id, channel, chat_id, title, bot_present, last_message_at) values ($1, $2, $3, $4, $5, $6)
     on conflict (org_id, channel, chat_id) do update set title = coalesce(excluded.title, c.title), bot_present = excluded.bot_present,
       last_message_at = greatest(c.last_message_at, excluded.last_message_at)
     returning ${COLS}`,
    [orgId, c.channel, c.chatId, c.title, c.botPresent, c.messageAt]);
  return rows[0]!;
}

export async function lockChat(db: Queryable, id: string): Promise<HouseChatRow | null> {
  const { rows } = await db.query<HouseChatRow>(`select ${COLS} from channel.house_chats where id = $1 for update`, [id]);
  return rows[0] ?? null;
}

export type ChatState = 'unlinked' | 'linked' | 'hidden';
const STATE_SQL: Record<ChatState, string> = {
  unlinked: 'c.house_id is null and not c.hidden', linked: 'c.house_id is not null', hidden: 'c.hidden',
};

export type ChatListRow = HouseChatRow & { addressText: string | null };

export async function listChats(db: Queryable, by: { state?: ChatState; id?: string }): Promise<ChatListRow[]> {
  const { rows } = await db.query<ChatListRow>(
    `select ${COLS.replace(/(^|, |\n\s+)(?=[a-z])/g, '$1c.')}, h.address->>'text' as "addressText"
     from channel.house_chats c left join core.houses h on h.id = c.house_id
     where ${by.state ? STATE_SQL[by.state] : 'true'} and ($1::uuid is null or c.id = $1)
     order by c.last_message_at desc nulls last, c.created_at desc limit 500`, [by.id ?? null]);
  return rows;
}

/** Чаты дома вместе с чатами домов, склеенных в него: привязка не переписывается, поэтому откат склейки возвращает чат сам. */
export async function chatsOfHouse(db: Queryable, houseId: string): Promise<{ id: string; title: string | null; lastMessageAt: Date | null }[]> {
  const { rows } = await db.query<{ id: string; title: string | null; lastMessageAt: Date | null }>(
    `with recursive same(id, depth) as (
       select $1::uuid, 0 union all select h.id, s.depth + 1 from core.houses h join same s on h.merged_into = s.id where s.depth < 5
     ) select id, title, last_message_at as "lastMessageAt" from channel.house_chats
     where house_id in (select id from same) order by created_at`, [houseId]);
  return rows;
}

export async function setLink(db: Queryable, id: string, l: { houseId: string | null; hidden: boolean; by: string }): Promise<void> {
  await db.query(
    `update channel.house_chats set house_id = $2, hidden = $3, linked_at = case when $2::uuid is null then null else now() end,
       linked_by = case when $2::uuid is null then null else $4::uuid end where id = $1`,
    [id, l.houseId, l.hidden, l.by]);
}
