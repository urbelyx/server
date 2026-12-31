import type { PoolClient } from 'pg';
import { attachReportPhotos, attachToNote } from '../repo/photos.ts';
import { conflict, forbidden } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { namesOf } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { isFormerAssignee } from '../repo/handovers.ts';
import { insertNote, notesOf, type NoteRow, type NoteSource, type PhoneTimes } from '../repo/notes.ts';
import * as repo from '../repo/tasks.ts';
import { allows, canView } from './access.ts';
import { dangersAbout, noticeDanger } from './danger.ts';
import { notVisible } from './moved.ts';
import { isOver, lockHouseIfOver, reportDanger } from './report-danger.ts';

const iso = (v: string | Date) => new Date(v).toISOString();
const isoOrNull = (v: string | null) => (v ? iso(v) : null);

export interface NoteInput extends Partial<PhoneTimes> {
  text: string;
}

/** Времена телефона нужны оба: по одному не понять, сколько запись ждала. */
export const phoneTimes = ({ composedAt, sentAt }: NoteInput): PhoneTimes | undefined => (composedAt && sentAt ? { composedAt, sentAt } : undefined);

/** Дольше запись в телефоне не лежит: вход живёт 30 дней. Больше — часы телефона переводили. */
const LONGEST_WAIT = 31 * 24 * 3600_000;

/** Когда запись сделана на самом деле, если она ждала связи: время прихода минус ожидание в телефоне. Сами часы телефона могут врать. */
export function writtenAt(arrivedAt: string | Date, phone: { composedAt: string | null; sentAt: string | null }): string | null {
  if (!phone.composedAt || !phone.sentAt) return null;
  const waited = Date.parse(iso(phone.sentAt)) - Date.parse(iso(phone.composedAt));
  return waited >= 60_000 && waited <= LONGEST_WAIT ? new Date(Date.parse(iso(arrivedAt)) - waited).toISOString() : null;
}

async function named(db: PoolClient, rows: NoteRow[]) {
  const names = await namesOf(db, [...new Set(rows.map((r) => r.authorId).filter((v): v is string => !!v))]);
  return rows.map((r) => ({
    ...r, createdAt: iso(r.createdAt), performedAt: isoOrNull(r.performedAt), composedAt: isoOrNull(r.composedAt), sentAt: isoOrNull(r.sentAt), writtenAt: writtenAt(r.createdAt, r),
    authorName: r.authorId ? (names.get(r.authorId) ?? null) : null,
  }));
}

export async function listNotes(db: PoolClient, me: Principal, taskId: string) {
  const task = await repo.getTask(db, taskId);
  if (!task || !canView(me, task)) throw await notVisible(db, me, task);
  return { items: await named(db, await notesOf(db, taskId)) };
}

/**
 * Промежуточный отчёт: статус и версия задачи не меняются, в журнал — только номер записи. Пишут, пока задача в работе; об опасности —
 * и к сданной, закрытой, отменённой: исполнитель там был и видел её, а другого места сказать об этом у него нет.
 */
export async function addProgress(db: PoolClient, me: Principal, taskId: string, text: string, phone?: PhoneTimes) {
  await lockHouseIfOver(db, taskId);
  const task = await repo.getTaskForUpdate(db, taskId);
  const danger = task !== null && !task.quiet && (await dangersAbout(db, taskId, text, { resident: false })).length > 0;
  // Задачу передали другой службе, пока работа шла: прежний исполнитель может дописать, что успел сделать.
  if (task && !allows(me, 'tasks.complete', task) && (task.status !== 'cancelled' || danger) && (await isFormerAssignee(db, taskId, me.userId))) {
    return keepProgress(db, me, task, text, phone);
  }
  if (!task || !canView(me, task)) throw await notVisible(db, me, task);
  // Пишет исполнитель (tasks.complete) или проверяющий — мастер, начальник участка (tasks.confirm).
  if (!allows(me, 'tasks.complete', task) && !allows(me, 'tasks.confirm', task)) throw forbidden();
  if (!['assigned', 'in_progress'].includes(task.status) && !danger) {
    throw conflict('Отчёт можно добавить только к задаче в работе', 'wrong_status');
  }
  return keepProgress(db, me, task, text, phone);
}

async function keepProgress(db: PoolClient, me: Principal, task: repo.Task, text: string, phone?: PhoneTimes) {
  const taskId = task.id;
  const note = await insertNote(db, { orgId: me.orgId, taskId, authorId: me.userId, kind: 'progress', text, from: phone });
  const written = phone ? writtenAt(note.createdAt, phone) : null;
  // Закрытую заявку никто не увидит: опасность из неё уходит в новую.
  const danger = isOver(task) ? await reportDanger(db, { orgId: me.orgId, actorId: me.userId }, task, text) : await noticeDanger(db, task, { said: text, source: 'report' }, true);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.note', objectType: 'task', objectId: taskId, details: { noteId: note.id, ...(written ? { writtenAt: written } : {}), ...(danger ?? {}) } });
  return (await named(db, [note]))[0]!;
}

/** Отчёт о выполнении и причина возврата хранятся каждой попыткой отдельно. */
export async function keepNote(db: PoolClient, me: Principal, taskId: string, kind: 'complete' | 'return', text: string | null | undefined) {
  if (!text || !text.trim()) return;
  const note = await insertNote(db, { orgId: me.orgId, taskId, authorId: me.userId, kind, text });
  if (kind === 'complete') await attachToNote(db, taskId, note.id, me.userId);
}

export interface ReportNote extends NoteSource {
  authorId: string;
  text: string | null;
  photoIds: string[];
}

/** Запись о выполнении из отчёта с телефона: автор — тот, кто делал работу, времена и фото — из отчёта. */
export async function keepReportNote(db: PoolClient, orgId: string, taskId: string, r: ReportNote): Promise<void> {
  const text = r.text?.trim() || 'Работа выполнена';
  const note = await insertNote(db, { orgId, taskId, authorId: r.authorId, kind: 'complete', text, from: r });
  await attachReportPhotos(db, r.photoIds, note.id);
  await attachToNote(db, taskId, note.id, r.authorId);
}
