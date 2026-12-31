// Пачки домовых чатов для помощника (ИИ): выдать, принять ответ, вернуть в очередь при сбое.
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../../db/pool.ts';
import { notFound } from '../../../../http/errors.ts';
import { getOrgSettings } from '../../../settings/index.ts';
import { addCall } from '../../repo/ai-budget.ts';
import * as queue from '../../repo/house-chat-queue.ts';
import { lockChat } from '../../repo/house-chats.ts';
import { activeTopics, topicsByIds } from '../../repo/house-chat-topics.ts';
import { mayAsk } from '../ai-budget.ts';
import { PROBLEM_KINDS } from '../problem-words.ts';
import { applyResult, followTasks } from './apply.ts';
import type { BatchResult, TopicState } from './fold.ts';
import { PROBLEM_LABELS, ZONES } from './labels.ts';

export const BATCH_SIZE = 30;
export const MAX_TOPICS = 12;
/** Сколько ждём ответа: чат никого не задерживает, поэтому дольше, чем в личном диалоге. */
export const BATCH_WAIT_MS = 120_000;
export const MAX_ATTEMPTS = 3;
const RETRY_PAUSE_MS = 15_000;
const TICK_MS = 1000;
const ZONE_LABELS = Object.entries(ZONES).map(([code, title]) => ({ code, title }));

export const refs = <T>(topics: T[]) => new Map(topics.map((t, i) => [`T${i + 1}`, t]));

/** Просроченные пачки — обратно в очередь. */
export async function expireBatches(db: PoolClient): Promise<void> {
  for (const b of await queue.expiredBatches(db)) {
    await queue.endBatch(db, b.batchId, { status: 'late' });
    await queue.releaseBatch(db, b.chatId, b.batchId, RETRY_PAUSE_MS);
  }
}

async function takeOne(db: PoolClient, orgId: string, chatId: string) {
  await followTasks(db, chatId);
  const messages = await queue.pendingMessages(db, chatId, BATCH_SIZE);
  if (messages.length === 0) {
    await queue.afterTake(db, chatId);
    return [];
  }
  const topics = await activeTopics(db, chatId, MAX_TOPICS);
  const batch = await queue.insertBatch(db, orgId, { chatId, topicIds: topics.map((t) => t.id), messageIds: messages.map((m) => m.id), waitMs: BATCH_WAIT_MS });
  await queue.afterTake(db, chatId);
  const authors = [...new Set(messages.map((m) => m.authorKey))];
  return [{
    id: batch.id, deadlineAt: batch.deadlineAt.toISOString(), problems: PROBLEM_LABELS, zones: ZONE_LABELS,
    messages: messages.map((m, i) => ({ n: i + 1, author: `Ж${authors.indexOf(m.authorKey) + 1}`, text: m.text })),
    topics: [...refs(topics)].map(([ref, t]) => ({ ref, problem: t.problem, summary: t.summary, reporters: t.reporters.length, status: t.status })),
  }];
}

async function takeDue(db: PoolClient, orgId: string, limit: number) {
  if (!(await getOrgSettings(db)).houseChats) return [];
  await expireBatches(db);
  // Предел расхода исчерпан: чат полежит и уйдёт на разбор правилам (jobs.ts, abandonedChats).
  if (!(await mayAsk(db))) return [];
  const out = [];
  for (const id of await queue.dueChats(db, limit, MAX_ATTEMPTS)) out.push(...(await takeOne(db, orgId, id)));
  return out;
}

/** Длинный опрос помощника. */
export async function takeBatches(pool: pg.Pool, orgId: string, waitSec: number, limit: number) {
  const until = Date.now() + waitSec * 1000;
  for (;;) {
    const items = await withOrg(pool, orgId, (db) => takeDue(db, orgId, limit));
    if (items.length > 0 || Date.now() + TICK_MS > until) return items;
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

export interface BatchAnswer {
  ok: boolean;
  result?: { messages: BatchResult['messages']; topics: (Omit<BatchResult['topics'][number], 'problem'> & { problem: string | null })[] };
  error?: string;
  model?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
}

/** В одном сообщении бывает две поломки — тогда оно повторяется с разными темами. Дважды в одну тему или рядом с «без темы» — ошибка. */
function repeatedWrongly(messages: BatchResult['messages']): boolean {
  const pairs = new Set(messages.map((m) => `${m.n}:${m.topic}`));
  const plain = new Set(messages.filter((m) => m.topic === null).map((m) => m.n));
  return pairs.size !== messages.length || messages.some((m) => m.topic !== null && plain.has(m.n));
}

/** Ссылки — только на сообщения и темы этой пачки; иначе ответ не принимается. Незнакомый ярлык — «не определено». */
export function checkResult(r: NonNullable<BatchAnswer['result']>, count: number, known: Map<string, TopicState>): BatchResult | null {
  const topicRefs = new Set(r.topics.map((t) => t.ref));
  if (topicRefs.size !== r.topics.length || r.topics.some((t) => t.ref.startsWith('T') && !known.has(t.ref))) return null;
  if (repeatedWrongly(r.messages)) return null;
  if (r.messages.some((m) => m.n < 1 || m.n > count || (m.topic !== null && !topicRefs.has(m.topic) && !known.has(m.topic)))) return null;
  return {
    messages: r.messages,
    topics: r.topics.map((t) => ({
      ...t, problem: t.problem && t.problem in PROBLEM_KINDS ? (t.problem as BatchResult['topics'][number]['problem']) : null,
      zone: t.zone in ZONES ? t.zone : 'unclear',
    })),
  };
}

/** Темы пачки по их ссылкам (T1…) в нынешнем состоянии: за время ответа задачу могли закрыть. */
export async function knownTopics(db: PoolClient, chatId: string, ids: string[]): Promise<Map<string, TopicState>> {
  await followTasks(db, chatId);
  const byId = new Map((await topicsByIds(db, ids)).map((t) => [t.id, t]));
  return new Map(ids.flatMap((id, i) => (byId.has(id) ? [[`T${i + 1}`, byId.get(id)!] as [string, TopicState]] : [])));
}

export async function answerBatch(db: PoolClient, orgId: string, actorId: string, id: string, a: BatchAnswer): Promise<{ accepted: boolean }> {
  const found = await queue.getBatch(db, id);
  if (!found) throw notFound();
  await addCall(db, orgId, { purpose: 'house', error: a.ok ? null : (a.error ?? 'failed'), inputTokens: a.inputTokens, outputTokens: a.outputTokens });
  const chat = (await lockChat(db, found.chatId))!;
  // Под блокировкой чата: пачку могли сбросить, пока ждали.
  const batch = (await queue.getBatch(db, id))!;
  if (batch.status !== 'taken') return { accepted: false };
  const usage = { model: a.model, latencyMs: a.latencyMs, inputTokens: a.inputTokens, outputTokens: a.outputTokens };
  if (!(await getOrgSettings(db)).houseChats || !chat.houseId) {
    await queue.dropQueue(db, chat.id);
    return { accepted: false };
  }
  const messages = await queue.batchMessages(db, id);
  const known = await knownTopics(db, chat.id, batch.topicIds);
  const result = !batch.expired && a.ok && a.result ? checkResult(a.result, messages.length, known) : null;
  if (!result) {
    await queue.endBatch(db, id, { ...usage, status: batch.expired ? 'late' : 'failed', error: a.error ?? (a.ok && !batch.expired ? 'bad_answer' : null) });
    await queue.releaseBatch(db, chat.id, id, RETRY_PAUSE_MS);
    return { accepted: false };
  }
  await queue.endBatch(db, id, { ...usage, status: 'answered' });
  await applyResult(db, orgId, actorId, chat, known, messages, result);
  return { accepted: true };
}
