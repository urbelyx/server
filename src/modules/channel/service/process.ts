// Приём событий бота и разбор диалогов. Текст разбирается после паузы (житель часто пишет по частям),
// кнопки и контакт — сразу. Опасность — тоже сразу, в том же запросе: ни паузы, ни помощника (ИИ), ни опроса очереди ботом тревога не ждёт.
import type { PoolClient } from 'pg';
import { interrupted, lostBase } from '../../../db/pool.ts';
import { staffStart } from '../../auth/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import { alarmTold, lastSeq } from '../repo/alarm.ts';
import { addPending, dueDialog, lockDialog, saveDialog, type DialogRow } from '../repo/dialogs.ts';
import { enqueue } from '../repo/outbox.ts';
import { photosOfEvent } from '../repo/photos.ts';
import { getResident, updateResident, upsertResident } from '../repo/residents.ts';
import { raisePlain } from './alarm.ts';
import { assist } from './assist.ts';
import { handle } from './engine.ts';
import { dangerIn, HAZARD_REPLIES, type HazardKind } from './hazard.ts';
import { dbPorts } from './ports.ts';
import { dangerAgain, skipsAssistant } from './talk.ts';
import { emptyState, type DialogState, type Input, type Outcome } from './types.ts';
import { wordsReleased } from './unparsed.ts';

export const PAUSE_MS = 6000;
const WARN_EVERY_MS = 10 * 60_000;
/** Сообщение шло дольше этого — в заявке будет сказано, когда житель его написал. */
const LATE_MS = 5 * 60_000;
/** Дольше бот слова не держит: такое время — ошибка часов, срок заявки по нему не считаем. */
const SANE_MS = 31 * 86_400_000;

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

/** Тревога не вышла ни одним способом. */
export class AlarmFailed extends Error {
  readonly kind: HazardKind;
  constructor(kind: HazardKind) {
    super('Об опасности сообщить не удалось');
    this.kind = kind;
  }
}

/** Помешало не само сообщение, а слова, которые бот держал в разговоре до него. */
export class HeldFailed extends Error {
  readonly dialogId: string;
  readonly danger: boolean;
  constructor(dialogId: string, cause: unknown) {
    super('Не разобраны прежние слова', { cause });
    this.dialogId = dialogId;
    this.danger = cause instanceof AlarmFailed;
  }
}

const stateOf = (row: DialogRow): DialogState => ({ ...emptyState(), ...(row.state as Partial<DialogState>) });
const portsOf = (db: PoolClient, orgId: string, actorId: string, row: DialogRow) =>
  dbPorts(db, { orgId, actorId, channel: row.channel, chatId: row.chatId, dialogId: row.id, residentId: row.residentId, writtenAt: stateOf(row).late });

async function save(db: PoolClient, orgId: string, row: DialogRow, out: Outcome, clearPending: boolean) {
  if (out.resident) await updateResident(db, row.residentId, out.resident);
  const before = stateOf(row);
  // Черновика может уже не быть: заявка ушла диспетчеру целиком, и разговор окончен. Об опасности ли она, видно по самой заявке.
  const danger = out.state.draft?.hazard === 'yes' || (out.state.seq > before.seq && (await alarmTold(db, row.residentId)));
  // Заявка отправлена, разговор начат заново — а житель всё ещё первый: номер заявки он тоже получит сразу.
  // О задержке сказано в заявке, и к следующей она не относится; без черновика рассказывать не о чем.
  const late = out.state.draft && out.state.seq === before.seq ? before.late : undefined;
  const state = { ...out.state, danger: danger ? new Date().toISOString() : before.danger, late };
  await saveDialog(db, row.id, state, clearPending);
  if (clearPending) await wordsReleased(db, row);
  await enqueue(db, orgId, row.channel, row.chatId, out.replies);
  row.state = state;
}

async function run(db: PoolClient, orgId: string, actorId: string, row: DialogRow, input: Input, clearPending: boolean) {
  const s = await getOrgSettings(db);
  const resident = { ...(await getResident(db, row.residentId)), accounts: s.residentAccounts, readings: s.residentAccounts && s.readingsExport };
  await save(db, orgId, row, await handle(portsOf(db, orgId, actorId, row), stateOf(row), resident, input), clearPending);
}

/** Какая опасность названа в сообщениях, которые ждут разбора. */
async function dangerWaiting(db: PoolClient, orgId: string, actorId: string, row: DialogRow): Promise<HazardKind | null> {
  const [state, text] = [stateOf(row), row.pending.join('\n')];
  return dangerIn(state.draft, text) ?? (await dangerAgain(portsOf(db, orgId, actorId, row), state, text))?.kind ?? null;
}

/**
 * Опасность разбирается сейчас же. Разговор сбился или тревога из него не вышла — слова жителя уходят диспетчеру как есть, новой заявкой:
 * исправления программы они ждать не могут. Не вышло и это — false, сообщения остаются ждать следующей попытки.
 */
async function alarm(db: PoolClient, orgId: string, actorId: string, row: DialogRow): Promise<boolean> {
  const [text, photos] = [row.pending.join('\n'), row.pendingPhotos];
  row.state = { ...stateOf(row), danger: new Date().toISOString() };
  const ways = [
    async () => {
      row.state = { ...stateOf(row), ai: null };
      await run(db, orgId, actorId, row, { kind: 'text', text, photos }, true);
    },
    async () => {
      const seq = 1 + (await lastSeq(db, row.channel, row.chatId));
      const out = await raisePlain(portsOf(db, orgId, actorId, row), seq, await getResident(db, row.residentId), text, photos);
      await save(db, orgId, row, { ...out, state: { ...out.state, warned: stateOf(row).warned } }, true);
    },
  ];
  for (const way of ways) {
    await db.query('savepoint alarm');
    try {
      await way();
      if (!(await alarmTold(db, row.residentId))) throw new Error('тревоги нет');
      Object.assign(row, { pending: [], pendingPhotos: [] });
      return true;
    } catch (err) {
      // Встречные действия база прервала — всё сообщение повторит вызывающий (withOrgRetry).
      if (interrupted(err)) throw err;
      await db.query('rollback to savepoint alarm');
      process.stderr.write(`Диалог ${row.id}: сообщение об опасности разобрать не вышло (${(err as { code?: string }).code ?? (err as Error).name})\n`);
    }
  }
  return false;
}

/**
 * Разобрать накопленный текст, если он есть. После паузы (mayWait) сначала спрашиваем помощника (ИИ) и, пока ждём,
 * разбор откладывается. Перед кнопкой не ждём: порядок важнее (берётся готовый ответ помощника, если он уже есть).
 */
async function flush(db: PoolClient, orgId: string, actorId: string, row: DialogRow, mayWait: boolean) {
  if (row.pending.length === 0 && row.pendingPhotos.length === 0) return;
  const kind = await dangerWaiting(db, orgId, actorId, row);
  if (kind) {
    if (!(await alarm(db, orgId, actorId, row))) throw new AlarmFailed(kind);
    return;
  }
  const state = stateOf(row);
  const step = skipsAssistant(state) ? { wait: false as const, hint: null } : await assist(db, orgId, row, state, mayWait);
  if (step.wait) return;
  row.state = { ...stateOf(row), ai: null };
  await run(db, orgId, actorId, row, { kind: 'text', text: row.pending.join('\n'), photos: row.pendingPhotos, hint: step.hint }, true);
  row.pending = [];
  row.pendingPhotos = [];
}

/** Памятка об опасности — сразу и не чаще раза в 10 минут на вид опасности. Разговор об опасности с этой минуты идёт раньше остальных. */
async function warn(db: PoolClient, orgId: string, row: DialogRow, kind: HazardKind) {
  const danger = new Date().toISOString();
  const state = { ...stateOf(row), danger };
  const last = state.warned?.[kind];
  const told = kind === 'reported' || (last !== undefined && Date.now() - Date.parse(last) < WARN_EVERY_MS);
  if (!told) state.warned = { ...state.warned, [kind]: danger };
  await saveDialog(db, row.id, state, false);
  row.state = state;
  if (!told) await enqueue(db, orgId, row.channel, row.chatId, [{ text: HAZARD_REPLIES[kind], buttons: [] }]);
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

/** Обычные слова ждут паузы: житель часто дописывает следом. Опасность — нет. */
async function acceptWords(db: PoolClient, orgId: string, actorId: string, row: DialogRow, text: string | null, photos: string[]) {
  await addPending(db, row.id, stateOf(row), text, photos, PAUSE_MS);
  row.pendingPhotos.push(...photos);
  if (text === null) return;
  row.pending.push(text);
  const kind = await dangerWaiting(db, orgId, actorId, row);
  if (!kind) return;
  await warn(db, orgId, row, kind);
  if (!(await alarm(db, orgId, actorId, row))) throw new AlarmFailed(kind);
}

/** Разбор мог задержаться: не отвечало ядро, мессенджер или сам разбор не выходил. */
function lateAt(e: ChannelEvent): string | undefined {
  const ago = Date.now() - Date.parse(e.sentAt);
  return ago > LATE_MS && ago < SANE_MS ? e.sentAt : undefined;
}

/** Разобрать записанное событие личного чата (service/incoming.ts). true — слова в разговоре ждут, пока житель допишет. */
export async function acceptEvent(db: PoolClient, orgId: string, actorId: string, e: ChannelEvent): Promise<boolean> {
  if (e.kind === 'chat_joined' || e.kind === 'chat_left') return false;
  // Сотрудник открыл ссылку входа или привязки MAX из приложения — это не житель.
  const text = e.kind === 'button' ? e.button : e.text;
  const staff = await staffStart(db, { orgId, channel: e.channel, senderId: e.sender.id, chatId: e.chat.id, text });
  if (staff) {
    await enqueue(db, orgId, e.channel, e.chat.id, [staff]);
    return false;
  }
  const resident = await upsertResident(db, orgId, e.channel, e.sender.id, e.sender.name ?? null);
  if (e.contact) await updateResident(db, resident.id, { phone: e.contact.phone, verified: e.contact.verified });
  const row = await lockDialog(db, orgId, e.channel, e.chat.id, resident.id);
  const photos = await photosOfEvent(db, e.channel, e.eventId, (e.attachments ?? []).flatMap((a) => (a.fileId ? [a.fileId] : [])));
  const now = immediateInput(e, photos.length > 0);
  row.state = { ...stateOf(row), late: stateOf(row).late ?? lateAt(e) };
  if (now) {
    await flush(db, orgId, actorId, row, false).catch((err: unknown) => {
      throw interrupted(err) || lostBase(err) ? err : new HeldFailed(row.id, err);
    });
    await run(db, orgId, actorId, row, now, false);
  } else if (e.text?.trim() || photos.length > 0) {
    await acceptWords(db, orgId, actorId, row, e.text?.trim() ? e.text.slice(0, 4000) : null, photos);
    return row.pending.length > 0 || row.pendingPhotos.length > 0;
  }
  return false;
}

/**
 * Разобрать один диалог, где пауза прошла (lateMs — и давно ли). found узнаёт его номер до разбора: при сбое видно, чей он.
 * false — таких нет.
 */
export async function processNext(db: PoolClient, orgId: string, actorId: string, found: (dialogId: string) => void, lateMs = 0): Promise<boolean> {
  const row = await dueDialog(db, lateMs);
  if (!row) return false;
  found(row.id);
  if (row.pending.length > 0 || row.pendingPhotos.length > 0) await flush(db, orgId, actorId, row, true);
  else await saveDialog(db, row.id, stateOf(row), true);
  return true;
}
