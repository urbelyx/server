// Ответ помощника → темы чата → решение «нужна ли задача». Без базы и сети. Помощник только раскладывает сообщения,
// решают пороги организации: сколько разных жителей и за какое время.
import type { OrgSettings } from '../../../settings/index.ts';
import type { ProblemKind } from '../problem-words.ts';
import { ALWAYS_HAZARD, HOUSE_WIDE } from './labels.ts';

export const MIN_CONFIDENCE = 0.7;
const MAX_REPORTERS = 50;

export interface TopicState {
  id: string | null;
  problem: ProblemKind | null;
  summary: string;
  zone: string;
  hazard: boolean;
  confidence: number;
  status: 'open' | 'resolved' | 'task' | 'muted' | 'closed';
  statusAt: number;
  reason: 'few_reporters' | 'low_confidence' | 'not_present' | 'daily_limit' | null;
  reporters: { key: string; at: number }[];
  firstAt: number;
  lastAt: number;
  taskId: string | null;
  /** Проблема есть сейчас (по последнему ответу). */
  present: boolean;
  /** Номера сообщений этой пачки о проблеме; в базе не хранится. */
  said?: number[];
}

export type MessageKind = 'complaint' | 'hazard' | 'resolved' | 'question' | 'notice' | 'advert' | 'past' | 'other';
export interface BatchResult {
  messages: { n: number; kind: MessageKind; topic: string | null }[];
  topics: {
    ref: string; problem: ProblemKind | null; summary: string; present: boolean; resolved: boolean; hazard: boolean; zone: string; confidence: number;
  }[];
}

const counts = (k: MessageKind) => k === 'complaint' || k === 'hazard';

function fresh(now: number): TopicState {
  return { id: null, problem: null, summary: '', zone: 'unclear', hazard: false, confidence: 0, status: 'open', statusAt: now, reason: null,
    reporters: [], firstAt: now, lastAt: now, taskId: null, present: true };
}

function applyLabels(t: TopicState, r: BatchResult['topics'][number], now: number) {
  t.problem = r.problem ?? t.problem;
  t.summary = r.summary || t.summary;
  t.zone = r.zone;
  t.confidence = r.confidence;
  t.present = r.present;
  t.hazard = t.hazard || r.hazard || ALWAYS_HAZARD.has(r.problem ?? '');
  if (r.resolved && t.status === 'open') {
    t.status = 'resolved';
    t.statusAt = now;
  } else if (!r.resolved && r.present && t.status === 'resolved') {
    // Снова сломалось: считаем жителей заново — прежние писали о прошлом случае.
    t.reporters = t.reporters.filter((x) => x.at > t.statusAt);
    t.status = 'open';
    t.statusAt = now;
  }
}

function addReporter(t: TopicState, key: string, at: number) {
  const prev = t.reporters.find((x) => x.key === key);
  t.reporters = [...t.reporters.filter((x) => x.key !== key), { key, at: Math.max(at, prev?.at ?? 0) }].slice(-MAX_REPORTERS);
  t.firstAt = Math.min(t.firstAt, at);
}

/**
 * Свести ответ с темами чата. known — темы, показанные помощнику (T1…). Возвращает изменившиеся темы.
 * Новая тема без единого сообщения о ней не создаётся; законченная к этому времени тема начинается заново.
 */
export function fold(known: Map<string, TopicState>, messages: { n: number; key: string; at: number }[], r: BatchResult, now: number): TopicState[] {
  const byRef = new Map<string, TopicState>();
  const touched = new Set<TopicState>();
  /** Задачу отменили, и сутки о теме молчим, но не об опасности: о ней соседи пишут заново. */
  const dangerAgain = (t: TopicState, topic: BatchResult['topics'][number]) => t.status === 'muted' && topic.present && !topic.resolved
    && (topic.hazard || ALWAYS_HAZARD.has(topic.problem ?? '')) && r.messages.some((m) => m.topic === topic.ref && m.kind === 'hazard');
  const wide = (problem: string | null) => (problem && HOUSE_WIDE.has(problem)
    ? [...byRef.values(), ...known.values()].find((t) => t.problem === problem && t.status !== 'closed') : undefined);
  for (const topic of r.topics) {
    const base = known.get(topic.ref);
    const alive = base && base.status !== 'closed' ? base : undefined;
    let t = alive ?? wide(topic.problem) ?? fresh(now);
    if (dangerAgain(t, topic)) {
      Object.assign(t, { status: 'closed', statusAt: now });
      touched.add(t);
      t = fresh(now);
    }
    applyLabels(t, topic, now);
    byRef.set(topic.ref, t);
    if (t.id) touched.add(t);
  }
  const author = new Map(messages.map((m) => [m.n, m]));
  for (const m of r.messages) {
    const t = m.topic ? (byRef.get(m.topic) ?? known.get(m.topic)) : undefined;
    const from = author.get(m.n);
    if (!t || !from || t.status === 'closed') continue;
    if (counts(m.kind)) {
      addReporter(t, from.key, from.at);
      (t.said ??= []).push(m.n);
      if (m.kind === 'hazard') t.hazard = true;
    } else if (m.kind !== 'notice') continue;
    t.lastAt = Math.max(t.lastAt, from.at);
    touched.add(t);
  }
  return [...touched];
}

export type Limits = Pick<OrgSettings, 'houseChatReporters' | 'houseChatHazardReporters' | 'houseChatWindowMinutes' | 'houseChatDailyTasks'>;

/** Сколько разных жителей писали за последние minutes. */
export const reportersWithin = (t: TopicState, minutes: number, now: number) => t.reporters.filter((x) => x.at >= now - minutes * 60_000).length;

/** Нужна ли задача по открытой теме; причина «почему нет» видна в карточке дома. */
export function decide(t: TopicState, cfg: Limits, today: number, now: number): 'create' | TopicState['reason'] {
  if (!t.present) return 'not_present';
  if (reportersWithin(t, cfg.houseChatWindowMinutes, now) < (t.hazard ? cfg.houseChatHazardReporters : cfg.houseChatReporters)) return 'few_reporters';
  if (t.confidence < MIN_CONFIDENCE) return 'low_confidence';
  // Опасному — вдвое больший предел: обычный не должен скрыть аварию.
  if (today >= cfg.houseChatDailyTasks * (t.hazard ? 2 : 1)) return 'daily_limit';
  return 'create';
}
