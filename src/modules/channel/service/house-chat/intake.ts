// Приём событий группового чата. Бот в чате молчит. Галочка houseChats выключена — ничего не записывается.
// Чат запоминается сразу; сообщения — только у чата, привязанного к дому, обезличенные и до разбора.
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { streetsInText } from '../../../houses/index.ts';
import { getOrgSettings } from '../../../settings/index.ts';
import { addMessage, pendingStats, schedule } from '../../repo/house-chat-queue.ts';
import { touchChat, type HouseChatRow } from '../../repo/house-chats.ts';
import { detectHazard } from '../hazard.ts';
import type { ChannelEvent } from '../process.ts';
import { normalize } from '../text.ts';
import { prepareMessage } from './text.ts';

/** Ждём, пока соседи напишут: разбор через 3 минуты после первого сообщения; опасность или много сообщений — сразу. */
export const PAUSE_MS = 3 * 60_000;
export const FULL_BATCH = 12;
/** От потока сообщений: столько ждут разбора от одного жителя и по чату всего. Опасность принимаем всегда. */
const MAX_PER_AUTHOR = 10;
const MAX_PENDING = 200;

/** Отпечаток автора: различить жителей внутри чата, не храня номера. */
const authorKey = (chat: HouseChatRow, senderId: string) => createHash('sha256').update(`${chat.salt}:${senderId}`).digest('hex').slice(0, 32);

export async function acceptGroupEvent(db: PoolClient, orgId: string, e: ChannelEvent): Promise<void> {
  const cfg = await getOrgSettings(db);
  if (!cfg.houseChats) return;
  const now = Date.now();
  // Часы MAX могут спешить: «из будущего» не бывает.
  const at = Math.min(Date.parse(e.sentAt) || now, now);
  const isMessage = e.kind === 'message';
  const chat = await touchChat(db, orgId, {
    channel: e.channel, chatId: e.chat.id, title: e.chat.title?.trim().slice(0, 200) || null, botPresent: e.kind !== 'chat_left',
    messageAt: isMessage ? new Date(at).toISOString() : null,
  });
  if (!isMessage || !e.text || !chat.houseId || at < now - cfg.houseChatWindowMinutes * 60_000) return;
  const text = prepareMessage(e.text, await streetsInText(db, e.text.slice(0, 1000)));
  if (!text) return;
  const key = authorKey(chat, e.sender.id);
  const queue = await pendingStats(db, chat.id, key, text);
  const urgent = detectHazard(normalize(text)) !== null;
  if (queue.same || (!urgent && (queue.own >= MAX_PER_AUTHOR || queue.total >= MAX_PENDING))) return;
  await addMessage(db, orgId, chat.id, { authorKey: key, text, sentAt: new Date(at).toISOString() });
  await schedule(db, chat.id, urgent || queue.total + 1 >= FULL_BATCH ? 0 : PAUSE_MS, urgent);
}
