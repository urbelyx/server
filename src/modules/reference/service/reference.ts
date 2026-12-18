// Справка бота: правила узнают вопрос, ответ — только согласованный текст организации. Ничего не придумывается.
import type { PoolClient } from 'pg';
import { badRequest } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as repo from '../repo/topics.ts';
import { matchCodes } from './rules.ts';

export interface ReferenceAnswer {
  code: string;
  text: string;
  buttons: string[];
}

const toAnswer = (t: repo.Topic): ReferenceAnswer => ({ code: t.code, text: t.answer!, buttons: t.buttons });

/** Первая по порядку правил согласованная тема, подходящая к вопросу. */
export async function matchTopic(db: PoolClient, normalized: string): Promise<ReferenceAnswer | null> {
  const codes = matchCodes(normalized);
  const agreed = new Map((await repo.agreedAmong(db, codes)).map((t) => [t.code, t]));
  const code = codes.find((c) => agreed.has(c));
  return code ? toAnswer(agreed.get(code)!) : null;
}

export async function agreedTopic(db: PoolClient, code: string): Promise<ReferenceAnswer | null> {
  const t = await repo.getTopic(db, code);
  return t && t.status === 'agreed' ? toAnswer(t) : null;
}

/** Темы для кнопки «Справка»: согласованные, кроме служебных (запасной ответ, телефоны для «срочно»). */
export async function menuTopics(db: PoolClient): Promise<{ code: string; title: string }[]> {
  const hidden = new Set(['fallback', 'bot_help', 'thanks']);
  return (await repo.listTopics(db, 'agreed')).filter((t) => !hidden.has(t.code)).map((t) => ({ code: t.code, title: t.title }));
}

export async function saveTopic(db: PoolClient, orgId: string, actorId: string | null, code: string, t: repo.TopicUpdate) {
  if (t.status === 'agreed' && !t.answer?.trim()) throw badRequest('Без текста ответа тему нельзя согласовать');
  const saved = await repo.upsertTopic(db, orgId, code, { ...t, hint: t.hint ?? null, answer: t.answer ?? null, buttons: t.buttons ?? [] });
  await record(db, { orgId, actorId, action: 'reference.saved', objectType: 'reference_topic', objectId: null, details: { code, status: t.status } });
  return saved;
}
