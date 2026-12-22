// Домовые чаты для сотрудников: список и привязка к дому (администратор), темы чата в карточке дома.
import type { PoolClient } from 'pg';
import { badRequest, notFound } from '../../../../http/errors.ts';
import { canonicalHouseId, houseBrief, houseExists, housesInText } from '../../../houses/index.ts';
import { record } from '../../../journal/index.ts';
import { serviceFilter, type Principal } from '../../../rights/index.ts';
import { taskBriefs } from '../../../tasks/index.ts';
import { dropQueue } from '../../repo/house-chat-queue.ts';
import { chatsOfHouse, listChats, lockChat, setLink, type ChatListRow, type ChatState } from '../../repo/house-chats.ts';
import { closeTopics, weekTopics } from '../../repo/house-chat-topics.ts';
import { kindTitle } from '../problem.ts';

async function toItem(db: PoolClient, c: ChatListRow) {
  const state: ChatState = c.hidden ? 'hidden' : c.houseId ? 'linked' : 'unlinked';
  const found = state === 'unlinked' && c.title ? await housesInText(db, c.title) : [];
  return {
    id: c.id, channel: c.channel, title: c.title, state, houseId: c.houseId, addressText: c.addressText, botPresent: c.botPresent,
    lastMessageAt: c.lastMessageAt, suggestedHouse: found.length === 1 ? { id: found[0]!.id, addressText: found[0]!.addressText } : null,
  };
}

export async function chatList(db: PoolClient, state?: ChatState) {
  const items = [];
  for (const c of await listChats(db, { state })) items.push(await toItem(db, c));
  return { items };
}

/** Привязать, отвязать, скрыть. Смена дома сбрасывает неразобранное и прежние темы: они были про другой дом. */
export async function updateChat(db: PoolClient, me: Principal, id: string, u: { houseId: string | null; hidden?: boolean }) {
  const hidden = u.hidden ?? false;
  if (hidden && u.houseId) throw badRequest('Скрытый чат нельзя привязать к дому');
  if (u.houseId && !(await houseExists(db, u.houseId))) throw badRequest('Дом не найден');
  const houseId = u.houseId ? await canonicalHouseId(db, u.houseId) : null;
  const chat = await lockChat(db, id);
  if (!chat) throw notFound();
  if (chat.houseId !== houseId || chat.hidden !== hidden) {
    if (chat.houseId !== houseId) {
      await dropQueue(db, id);
      await closeTopics(db, id);
    }
    await setLink(db, id, { houseId, hidden, by: me.userId });
    await record(db, { orgId: me.orgId, actorId: me.userId, action: 'channel.house_chat_updated', objectType: 'house_chat', objectId: id,
      details: { houseId, previousHouseId: chat.houseId, hidden } });
  }
  return toItem(db, (await listChats(db, { id }))[0]!);
}

/** Чаты дома и темы за 7 дней. Чужой участок — «не найдено», как в карточке дома. */
export async function houseChats(db: PoolClient, me: Principal, asked: string) {
  const houseId = await canonicalHouseId(db, asked);
  const house = await houseBrief(db, houseId);
  const services = serviceFilter(me, 'accounts.view');
  if (!house || (services && !(house.serviceId && services.includes(house.serviceId)))) throw notFound();
  const chats = await chatsOfHouse(db, houseId);
  const topics = await weekTopics(db, chats.map((c) => c.id));
  const numbers = new Map((await taskBriefs(db, topics.flatMap((t) => t.taskId ?? []))).map((b) => [b.id, b.number]));
  return {
    items: chats.map((c) => ({
      ...c,
      topics: topics.filter((t) => t.chatId === c.id).map((t) => ({
        id: t.id, problem: t.problem, title: t.problem ? kindTitle(t.problem) : 'Другое', summary: t.summary, zone: t.zone, hazard: t.hazard,
        status: t.status, reason: t.status === 'open' ? t.reason : null, reporters: t.reporters.length,
        firstAt: new Date(t.firstAt).toISOString(), lastAt: new Date(t.lastAt).toISOString(),
        taskId: t.taskId, taskNumber: t.taskId ? (numbers.get(t.taskId) ?? null) : null,
      })),
    })),
  };
}
