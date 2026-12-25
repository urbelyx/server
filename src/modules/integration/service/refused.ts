// Звонок, который ядро не приняло: форма записи не та или её значение не берёт база. Агент запись не повторит, поэтому из неё берётся
// всё, что читается, и о ней узнаёт диспетчер (tasks, service/refused-call.ts). Номер остаётся и в журнале.
import type { PoolClient } from 'pg';
import { callRefused } from '../../tasks/index.ts';
import { findCall, saveCall } from '../repo/calls.ts';
import { isNewer } from './batch.ts';
import type { Who } from './calls.ts';

const STATES = ['open', 'transferred', 'dispatcher_closed', 'finished', 'cancelled'];

/** Строка не длиннее max; другое значение, пустота — null. Знаки, которые база не хранит, убираются. */
function words(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  return [...v.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '')].slice(0, max).join('').trim() || null;
}

/** Время звонка: не читается или из будущего — время чтения. */
function moment(v: unknown, readAt: string): string {
  const at = typeof v === 'string' ? Date.parse(v) : NaN;
  return new Date(at <= Date.now() ? at : Date.parse(readAt)).toISOString();
}

export async function refusedCall(db: PoolClient, w: Who, raw: unknown): Promise<void> {
  const c = (raw ?? {}) as Record<string, unknown>;
  const externalId = c.externalId;
  // Без номера запись во внешней системе не найти, и отличить новую от прежней нельзя.
  if (typeof externalId !== 'string' || externalId !== words(externalId, 64)) return;
  const existing = await findCall(db, w.connector, externalId);
  if (existing && isNewer(existing.readAt, w.readAt)) return;
  const receivedAt = moment(c.receivedAt, w.readAt);
  // История, загруженная при подключении, людей не зовёт.
  if (!existing?.taskId && Date.parse(receivedAt) < w.since) return;
  const state = STATES.find((s) => s === c.state) ?? 'open';
  const topicCode = words(c.topicCode, 64) ?? 'не прочитана';
  const address = (c.address ?? {}) as Record<string, unknown>;
  const premise = words(address.premise, 50);
  const place = words(address.text, 300);
  const taskId = await callRefused(db, w, {
    sourceId: `${w.connector}:${externalId}`, externalId, receivedAt, topic: words(c.topicText, 200) ?? words(c.topicCode, 64),
    // Предел с запасом: полный текст хранится в ходе заявки частями.
    text: words(c.text, 20_000), address: place && premise ? `${place}, кв. ${premise}` : place, phone: words(c.applicantPhone, 32),
    over: state === 'finished' || state === 'cancelled',
  }, existing?.taskId ?? null);
  if (existing?.taskId) return;
  await saveCall(db, {
    orgId: w.orgId, connector: w.connector, externalId, receivedAt, topicCode, state, externalStateCode: null, routedTo: null,
    externalDueAt: null, taskId, noticeId: null, readAt: w.readAt,
  });
}
