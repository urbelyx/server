// Приём событий бота и разбор диалогов. Текст разбирается после паузы (житель часто пишет по частям),
// кнопки и контакт — сразу; предупреждение об опасности — сразу, не дожидаясь паузы.
import type { PoolClient } from 'pg';
import { staffStart } from '../../auth/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { apart } from '../../../db/apart.ts';
import { addPending, dueDialogs, lockDialog, postpone, saveDialog, seenEvent, type DialogRow } from '../repo/dialogs.ts';
import { enqueue } from '../repo/outbox.ts';
import { photosOfEvent } from '../repo/photos.ts';
import { getResident, updateResident, upsertResident } from '../repo/residents.ts';
import { assist } from './assist.ts';
import { handle } from './engine.ts';
import { detectHazard, HAZARD_REPLIES } from './hazard.ts';
import { acceptGroupEvent } from './house-chat/intake.ts';
import { dbPorts, type DialogRef } from './ports.ts';
import { skipsAssistant } from './talk.ts';
import { normalize } from './text.ts';
import { emptyState, type DialogState, type Input } from './types.ts';

export const PAUSE_MS = 6000;
const WARN_EVERY_MS = 10 * 60_000;
/** Через сколько пробовать снова диалог, на котором разбор сломался. */
const RETRY_MS = 60_000;

export interface ChannelEvent {
  eventId: string;
  channel: 'max';
  kind: 'message' | 'button' | 'started' | 'chat_joined' | 'chat_left';
  chat: { id: string; kind: 'dialog' | 'group'; title?: string | null };
  sender: { id: string; name?: string | null };
  text?: string | null;
  button?: string | null;
  contact?: { phone: string; verified: boolean } | null;
  attachments?: { kind: string; fileId?: string | null }[];
  sentAt: string;
}

const stateOf = (row: DialogRow): DialogState => ({ ...emptyState(), ...(row.state as Partial<DialogState>) });

async function run(db: PoolClient, orgId: string, actorId: string, row: DialogRow, input: Input, clearPending: boolean) {
  const ref: DialogRef = { orgId, actorId, channel: row.channel, chatId: row.chatId, dialogId: row.id, residentId: row.residentId };
  const s = await getOrgSettings(db);
  const resident = { ...(await getResident(db, row.residentId)), accounts: s.residentAccounts, readings: s.residentAccounts && s.readingsExport };
  const before = stateOf(row);
  const out = await handle(dbPorts(db, ref), before, resident, input);
  if (out.resident) await updateResident(db, row.residentId, out.resident);
  // Заявка отправлена, разговор начат заново — а житель всё ещё первый: номер заявки он тоже получит сразу.
  const state = { ...out.state, danger: out.state.draft?.hazard === 'yes' ? new Date().toISOString() : before.danger };
  await saveDialog(db, row.id, state, clearPending);
  await enqueue(db, orgId, row.channel, row.chatId, out.replies);
  row.state = state;
}

/**
 * Разобрать накопленный текст, если он есть. После паузы (mayWait) сначала спрашиваем помощника (ИИ) и, пока ждём,
 * разбор откладывается. Перед кнопкой не ждём: порядок важнее (берётся готовый ответ помощника, если он уже есть).
 */
async function flush(db: PoolClient, orgId: string, actorId: string, row: DialogRow, mayWait: boolean) {
  if (row.pending.length === 0 && row.pendingPhotos.length === 0) return;
  const state = stateOf(row);
  const step = skipsAssistant(state) ? { wait: false as const, hint: null } : await assist(db, orgId, row, state, mayWait);
  if (step.wait) return;
  row.state = { ...stateOf(row), ai: null };
  await run(db, orgId, actorId, row, { kind: 'text', text: row.pending.join('\n'), photos: row.pendingPhotos, hint: step.hint }, true);
  row.pending = [];
  row.pendingPhotos = [];
}

/** Предупреждение об опасности — сразу и не чаще раза в 10 минут на вид опасности. */
async function warn(db: PoolClient, orgId: string, row: DialogRow, text: string) {
  const kind = detectHazard(normalize(text));
  if (!kind) return;
  const danger = new Date().toISOString();
  const state = { ...stateOf(row), danger };
  const last = state.warned?.[kind];
  const again = last !== undefined && Date.now() - Date.parse(last) < WARN_EVERY_MS;
  if (!again) state.warned = { ...state.warned, [kind]: danger };
  await saveDialog(db, row.id, state, false);
  row.state = state;
  if (!again) await enqueue(db, orgId, row.channel, row.chatId, [{ text: HAZARD_REPLIES[kind], buttons: [] }]);
}

function immediateInput(e: ChannelEvent, photos: boolean): Input | null {
  if (e.kind === 'started') return { kind: 'started' };
  if (e.kind === 'button') return e.button ? { kind: 'button', action: e.button } : null;
  if (e.contact) return { kind: 'contact', phone: e.contact.phone, verified: e.contact.verified };
  if (!e.text?.trim() && !photos && (e.attachments?.length ?? 0) > 0) {
    return { kind: 'attachment', image: e.attachments!.some((a) => a.kind === 'image') };
  }
  return null;
}

/** Нулевой символ и половинки эмодзи база не хранит: из-за одного такого сообщения бот встал бы на нём для всех жителей. */
const storable = <T extends string | null | undefined>(v: T): T => (typeof v === 'string' ? (Buffer.from(v.replaceAll('\u0000', '')).toString() as T) : v);

export async function acceptEvent(db: PoolClient, orgId: string, actorId: string, raw: ChannelEvent) {
  const e: ChannelEvent = {
    ...raw, eventId: storable(raw.eventId), text: storable(raw.text), button: storable(raw.button),
    chat: { ...raw.chat, id: storable(raw.chat.id), title: storable(raw.chat.title) }, sender: { id: storable(raw.sender.id), name: storable(raw.sender.name) },
  };
  if (await seenEvent(db, orgId, e.channel, e.eventId)) return { accepted: true, duplicate: true };
  // Групповые чаты: бот в них молчит; привязанные к дому разбирает помощник (галочка houseChats).
  if (e.chat.kind === 'group') {
    await acceptGroupEvent(db, orgId, e);
    return { accepted: true, duplicate: false };
  }
  if (e.kind === 'chat_joined' || e.kind === 'chat_left') return { accepted: true, duplicate: false };
  // Сотрудник открыл ссылку входа или привязки MAX из приложения — это не житель.
  const text = e.kind === 'button' ? e.button : e.text;
  const staff = await staffStart(db, { orgId, channel: e.channel, senderId: e.sender.id, chatId: e.chat.id, text });
  if (staff) {
    await enqueue(db, orgId, e.channel, e.chat.id, [staff]);
    return { accepted: true, duplicate: false };
  }
  const resident = await upsertResident(db, orgId, e.channel, e.sender.id, e.sender.name ?? null);
  if (e.contact) await updateResident(db, resident.id, { phone: e.contact.phone, verified: e.contact.verified });
  const row = await lockDialog(db, orgId, e.channel, e.chat.id, resident.id);
  const photos = await photosOfEvent(db, e.channel, e.eventId, (e.attachments ?? []).flatMap((a) => (a.fileId ? [a.fileId] : [])));
  const now = immediateInput(e, photos.length > 0);
  if (now) {
    await flush(db, orgId, actorId, row, false);
    await run(db, orgId, actorId, row, now, false);
  } else if (e.text?.trim() || photos.length > 0) {
    if (e.text?.trim()) await warn(db, orgId, row, e.text);
    await addPending(db, row.id, e.text?.trim() ? e.text.slice(0, 4000) : null, photos, PAUSE_MS);
  }
  return { accepted: true, duplicate: false };
}

/**
 * Разобрать диалоги, где пауза прошла. Возвращает, сколько разобрано. Каждый — в своей точке отката: сбой на одном
 * не отменяет ответы остальным. Слова этого жителя остаются на месте, следующая попытка через минуту.
 */
export async function processDue(db: PoolClient, orgId: string, actorId: string, limit = 20): Promise<number> {
  const rows = await dueDialogs(db, limit);
  let done = 0;
  for (const row of rows) {
    const ok = await apart(db, `разбор диалога ${row.id}`, async () => {
      if (row.pending.length > 0 || row.pendingPhotos.length > 0) await flush(db, orgId, actorId, row, true);
      else await saveDialog(db, row.id, stateOf(row), true);
    });
    if (ok) done++;
    else await postpone(db, row.id, RETRY_MS);
  }
  return done;
}
