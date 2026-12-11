// Приём обращений из журнала звонков внешней системы: каждое обращение — задача ядра (или повтор к открытой).
import type { PoolClient } from 'pg';
import { taskFromCall, type CallState } from '../../tasks/index.ts';
import { findCall, saveCall } from '../repo/calls.ts';
import { serviceForRoute, workTypeForTopic } from '../repo/mappings.ts';
import { houseIdOf } from '../repo/refs.ts';
import { saveStream } from '../repo/state.ts';
import { eachItem, type BatchMeta, type BatchResult, type Outcome } from './batch.ts';

interface Call {
  externalId: string;
  receivedAt: string;
  topicCode: string;
  topicText?: string | null;
  text?: string | null;
  address: { text: string; houseExternalId?: string | null; premise?: string | null; entrance?: string | null };
  applicantPhone?: string | null;
  routedTo?: string | null;
  externalDueAt?: string | null;
  state: CallState;
  externalStateCode?: string | null;
}

interface Who {
  orgId: string;
  actorId: string;
  connector: string;
  readAt: string;
}

async function acceptCall(db: PoolClient, w: Who, c: Call): Promise<Outcome> {
  const existing = await findCall(db, w.connector, c.externalId);
  if (existing && Date.parse(existing.readAt) > Date.parse(w.readAt)) return 'unchanged';
  const house = c.address.houseExternalId ? await houseIdOf(db, w.connector, c.address.houseExternalId) : null;
  const outcome = await taskFromCall(db, w.orgId, w.actorId, {
    sourceId: `${w.connector}:${c.externalId}`,
    receivedAt: c.receivedAt,
    workTypeId: await workTypeForTopic(db, w.connector, c.topicCode),
    serviceId: c.routedTo ? await serviceForRoute(db, w.connector, c.routedTo) : null,
    topicLabel: c.topicText ?? c.topicCode,
    text: c.text ?? null,
    address: { houseId: house, text: c.address.text, premise: c.address.premise ?? null, entrance: c.address.entrance ?? null },
    applicantPhone: c.applicantPhone ?? null,
    externalDueAt: c.externalDueAt ?? null,
    state: c.state,
  }, existing?.taskId ?? null);
  const changed = await saveCall(db, {
    orgId: w.orgId, connector: w.connector, externalId: c.externalId, receivedAt: c.receivedAt, topicCode: c.topicCode,
    state: c.state, externalStateCode: c.externalStateCode ?? null, routedTo: c.routedTo ?? null,
    externalDueAt: c.externalDueAt ?? null, taskId: outcome.taskId, readAt: w.readAt,
  });
  if (!existing) return 'created';
  return changed || outcome.result === 'updated' ? 'updated' : 'unchanged';
}

/**
 * Правила (README модуля): вид работ — по словарю тем, служба — по словарю служб, иначе служба вида работ
 * или служба по умолчанию; тема неизвестна — задача в очереди с пометкой unknown_topic.
 */
export async function pushCalls(
  db: PoolClient,
  orgId: string,
  actorId: string,
  batch: BatchMeta & { items: unknown[] },
): Promise<BatchResult> {
  const who = { orgId, actorId, connector: batch.connector, readAt: batch.readAt };
  const result = await eachItem<Call>(db, batch.items, 'Call', (c) => c.externalId, (c) => acceptCall(db, who, c));
  await saveStream(db, { orgId, connector: batch.connector, stream: 'calls', cursor: batch.cursor ?? null, readAt: batch.readAt, full: false });
  return result;
}
