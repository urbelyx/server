// Звонок, который ядро не приняло: форма записи не та или её значение не берёт база. Агент запись не повторит, поэтому из неё берётся
// всё, что читается, и о ней узнаёт диспетчер (tasks, service/refused-call.ts). Номер остаётся и в журнале.
import type { PoolClient } from 'pg';
import { houseByExternal, resolveHouse } from '../../houses/index.ts';
import { callRefused, type CallState } from '../../tasks/index.ts';
import { findCall, saveCall } from '../repo/calls.ts';
import { isNewer } from './batch.ts';
import { goesToNotice, knownTopic, outageFor, toNotice } from './call-kind.ts';
import type { Who } from './calls.ts';

const STATES: CallState[] = ['open', 'transferred', 'dispatcher_closed', 'finished', 'cancelled'];

/** Строка не длиннее max; другое значение, пустота — null. Знаки, которые база не хранит, убираются. */
function words(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null;
  return [...v.replaceAll('\u0000', '').replace(/\p{Surrogate}/gu, '')].slice(0, max).join('').trim() || null;
}

/** У оповещения хода нет: что не поместилось, видно в самой записи. */
const cut = (text: string) => (text.length > 2000 ? `${words(text, 1900)}… Дальше в записи звонка.` : text);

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
  const topicText = words(c.topicText, 200);
  const address = (c.address ?? {}) as Record<string, unknown>;
  const premise = words(address.premise, 50);
  const place = words(address.text, 300);
  // Предел с запасом: полный текст хранится в ходе заявки частями.
  const text = words(c.text, 20_000);
  const read = { externalId, receivedAt, topicCode, topicText, text, state, address: { text: place ?? 'Адрес в записи звонка', entrance: words(address.entrance, 20) } };
  const wt = await knownTopic(db, w.connector, topicCode);
  const known = words(address.houseExternalId, 64);
  const houseId = (known && (await houseByExternal(db, w.connector, known))) || (place && (await resolveHouse(db, place))) || null;
  const row = {
    orgId: w.orgId, connector: w.connector, externalId, receivedAt, topicCode, state, externalStateCode: null, routedTo: null, externalDueAt: null, readAt: w.readAt,
  };
  // Плановые работы — черновик оповещения, как у принятой записи: заявок и «возможной аварии» по ним нет.
  if (goesToNotice(existing, wt, read)) {
    const { noticeId } = await toNotice(db, w, { ...read, text: text && cut(text) }, wt?.title ?? topicText ?? topicCode, houseId);
    await saveCall(db, { ...row, taskId: null, noticeId });
    return;
  }
  const taskId = await callRefused(db, w, {
    sourceId: `${w.connector}:${externalId}`, externalId, receivedAt, topic: topicText ?? words(c.topicCode, 64), text, houseId,
    address: place && premise ? `${place}, кв. ${premise}` : place, entrance: read.address.entrance, phone: words(c.applicantPhone, 32),
    over: state === 'finished' || state === 'cancelled',
    outage: existing?.taskId ? null : await outageFor(db, read, w.hints.get(c) ?? null, wt, houseId),
  }, existing?.taskId ?? null);
  if (!existing?.taskId) await saveCall(db, { ...row, taskId, noticeId: null });
}
