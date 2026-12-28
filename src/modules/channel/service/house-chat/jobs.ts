// Фоновая работа по домовым чатам (раз в минуту): вернуть просроченные пачки, разобрать правилами то, на что помощник не ответил,
// закончить темы вслед за задачами, удалить сообщения и старые темы.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { apart } from '../../../../db/apart.ts';
import { withOrg } from '../../../../db/pool.ts';
import { getOrgSettings } from '../../../settings/index.ts';
import { organizationIds } from '../../../tasks/index.ts';
import * as queue from '../../repo/house-chat-queue.ts';
import { lockChat } from '../../repo/house-chats.ts';
import { activeTopics, closeMuted, purgeTopics } from '../../repo/house-chat-topics.ts';
import { applyResult, followTasks } from './apply.ts';
import { expireBatches, MAX_ATTEMPTS, MAX_TOPICS, refs } from './batches.ts';
import { rulesResult } from './rules.ts';

const ABANDONED = { attempts: MAX_ATTEMPTS, waitMs: 10 * 60_000, urgentAttempts: 1, urgentWaitMs: 2 * 60_000 };

async function byRules(db: PoolClient, orgId: string, chatId: string): Promise<void> {
  const chat = (await lockChat(db, chatId))!;
  const messages = await queue.pendingMessages(db, chatId, 200);
  const known = refs(await activeTopics(db, chatId, MAX_TOPICS));
  await queue.afterTake(db, chatId);
  if (messages.length > 0) await applyResult(db, orgId, null, chat, known, messages, rulesResult(messages.map((m, i) => ({ n: i + 1, text: m.text })), known), true);
  await queue.afterTake(db, chatId);
}

export async function houseChatStep(db: PoolClient, orgId: string): Promise<void> {
  const cfg = await getOrgSettings(db);
  if (cfg.houseChats) {
    await expireBatches(db);
    await followTasks(db, null);
    await closeMuted(db);
    for (const id of await queue.abandonedChats(db, ABANDONED)) await apart(db, `домовой чат ${id}`, () => byRules(db, orgId, id));
    await queue.purgeQueue(db, cfg.houseChatWindowMinutes);
  } else {
    await queue.dropQueue(db, null);
  }
  await purgeTopics(db);
}

export async function runHouseChatJobs(pool: pg.Pool): Promise<void> {
  for (const orgId of await organizationIds(pool)) await withOrg(pool, orgId, (db) => houseChatStep(db, orgId));
}
