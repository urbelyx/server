// Чем становится запись звонка: черновиком оповещения, заявкой на проверку связи с отключением или обычной заявкой. Правила одни
// и для принятой записи, и для непринятой: иначе плановые работы и известное отключение считались бы «возможной аварией».
import type { PoolClient } from 'pg';
import { detectHazard } from '../../hazard/index.ts';
import { noticeFromSource } from '../../notices/index.ts';
import { callComplaint, isPlannedNotice, matchOutage } from '../../outages/index.ts';
import type { CallState } from '../../tasks/index.ts';
import { getWorkType, type WorkType } from '../../worktypes/index.ts';
import { workTypeForTopic } from '../repo/mappings.ts';
import type { Outcome } from './batch.ts';
import type { Who } from './calls.ts';

interface Said {
  topicCode: string;
  topicText?: string | null;
  text?: string | null;
  state: CallState;
}

interface Written extends Said {
  externalId: string;
  receivedAt: string;
  address: { text: string; entrance?: string | null };
  externalDueAt?: string | null;
}

export type Target = { taskId: string | null; noticeId: string | null; result: Outcome };

/** Вид работ по словарю тем; тема незнакома — null. */
export async function knownTopic(db: PoolClient, connector: string, topicCode: string): Promise<WorkType | null> {
  const id = await workTypeForTopic(db, connector, topicCode);
  return id ? getWorkType(db, id) : null;
}

/** existing — чем эта запись уже стала. */
export function goesToNotice(existing: { taskId: string | null } | null, wt: WorkType | null, c: Said): boolean {
  // Плановые отключения учётная система ведёт обычными темами: узнаём их по словам, жалобы остаются заявками.
  const planned = Boolean(wt?.notification) || isPlannedNotice(c.topicText ?? c.topicCode, c.text ?? null);
  // Названа опасность — это заявка, даже среди слов о плановых работах: черновик оповещения никого не позовёт.
  const danger = detectHazard(c.text ?? '') !== null;
  // Обращение, уже ставшее задачей или оповещением, своим видом не меняется; опасность, дописанная к оповещению, заводит заявку.
  const over = c.state === 'finished' || c.state === 'cancelled';
  return existing ? existing.taskId === null && (!danger || over) : planned && !danger;
}

/** Плановые работы и отключения (вид работ-оповещение) — черновик оповещения по дому, не задача. */
export async function toNotice(db: PoolClient, w: Who, c: Written, title: string, houseId: string | null): Promise<Target> {
  const n = await noticeFromSource(db, w.actorId, {
    orgId: w.orgId, houseId, addressText: c.address.text, title, text: c.text ?? null, sourceKind: 'call',
    sourceId: `${w.connector}:${c.externalId}`, receivedAt: c.receivedAt, untilAt: c.externalDueAt ?? null, externalState: c.state,
  });
  return { taskId: null, noticeId: n.noticeId, result: n.result };
}

/**
 * Звонок о ресурсе, который в это время был отключён по адресу. Опасность, своя поломка и ресурс, который не отключали, —
 * обычный порядок. Названо несколько ресурсов — отключены должны быть все.
 */
export async function outageFor(db: PoolClient, c: Omit<Written, 'externalId'>, hint: string | null, wt: WorkType | null, houseId: string | null) {
  const topic = c.topicText ?? c.topicCode;
  if (!houseId || detectHazard(c.text ?? '') || detectHazard(topic)) return null;
  const resources = callComplaint({ topic, workType: wt?.title, hint, text: c.text ?? null });
  if (!resources) return null;
  let first: { id: string; overdue: boolean } | null = null;
  for (const resource of resources) {
    const m = await matchOutage(db, { resource, houseId, entrance: c.address.entrance, at: c.receivedAt });
    if (!m) return null;
    first ??= { id: m.outage.id, overdue: m.overdue };
  }
  return first;
}
