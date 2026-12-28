// Действие отклонили, а в словах к нему назвали опасность. Отказ в действии слов не отменяет: запись остаётся, людей зовём.
import type { PoolClient } from 'pg';
import { newMentions, type HazardKind } from '../../hazard/index.ts';
import { entriesFor, record, type JournalRow } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getHandover } from '../repo/handovers.ts';
import { insertNote, notesOf } from '../repo/notes.ts';
import { offerOf } from '../repo/offers.ts';
import { getReport } from '../repo/reports.ts';
import { getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { allows, canHandOver, settlesHandovers } from './access.ts';
import { dangersAbout, heldElsewhere, noticeDanger, openKinds } from './danger.ts';
import { fingerprint } from './fingerprint.ts';
import { lastAssignment } from './report-assignment.ts';
import { isOver, lastContinuation, lockHouseIfOver, reportDanger } from './report-danger.ts';

/** Слова к действию и то, о чём они: заявка, передача или отчёт. */
export interface ActionWords {
  about: { taskId: string; offerId?: string } | { handoverId: string } | { reportId: string };
  said?: string | null;
  /** Новое описание заявки целиком: опасность ищется только в том, чего раньше не было. */
  description?: string | null;
  /** Действие закрывает заявку: об опасности, которую уже ведёт другая заявка, второй раз не зовём (danger.ts, heldElsewhere). */
  closing?: boolean;
}

/** Добавка к отказу: человек видит, что действия не было, но об опасности уже знают. */
export const HEARD = 'Слова об опасности сохранены в заявке, сигнал об аварии отправлен';
/** То же на повтор прежнего запроса, когда опасность уже сняли: сигнала нет, и обещать его нельзя. */
export const HEARD_BEFORE = 'По этим словам людей уже вызывали, и опасность сняли. Если она есть сейчас, напишите о ней ещё раз';

/** Права, с которыми и так пишут слова к заявке. Просмотра мало. */
const WRITES = ['tasks.complete', 'tasks.confirm', 'tasks.assign'];

/** Заявка, о которой слова, и сторона ли человек: заявку предложили ему или передают его службе. */
async function find(db: PoolClient, me: Principal, about: ActionWords['about']): Promise<{ taskId: string; party: boolean } | null> {
  if ('taskId' in about) {
    const offer = about.offerId ? await offerOf(db, { id: about.offerId, taskId: about.taskId, personId: me.userId }) : null;
    return { taskId: about.taskId, party: offer !== null };
  }
  if ('reportId' in about) {
    const report = await getReport(db, about.reportId);
    return report && { taskId: report.taskId, party: false };
  }
  const h = await getHandover(db, about.handoverId);
  return h && { taskId: h.taskId, party: settlesHandovers(me) || canHandOver(me, h.fromServiceId) || canHandOver(me, h.toServiceId) };
}

/** Вправе ли писать о заявке: по праву в службе или потому, что раньше сам её вёл. */
const mayWrite = (me: Principal, task: Task, entries: JournalRow[]): boolean =>
  WRITES.some((p) => allows(me, p, task)) || lastAssignment(entries, me.userId) !== null;

const textOf = (w: ActionWords): string => (w.said ?? w.description)?.trim() ?? '';

/** Заявка, где сейчас живут опасности из этих слов: сама или та, что её продолжила. */
const placeOf = async (db: PoolClient, task: Task): Promise<Task | null> => (isOver(task) ? lastContinuation(db, task.id) : task);

/** Обо всех этих опасностях сигнал ещё идёт. */
async function ringing(db: PoolClient, task: Task, kinds: HazardKind[]): Promise<boolean> {
  const at = await placeOf(db, task);
  const open = at ? await openKinds(db, at.id) : [];
  return kinds.length > 0 && kinds.every((k) => open.includes(k));
}

/** Отпечаток запроса: тот же ключ и те же слова. Сам ключ в журнал не пишется. */
const markOf = (key: string, text: string): string => fingerprint({ key, text });

const sameRequest = (entries: JournalRow[], userId: string, mark: string): JournalRow | undefined =>
  entries.find((e) => e.actorId === userId && e.details.refused === true && e.details.request === mark);

/** Слова этого запроса уже сохранил его прежний отказ: со второго раза действие может пройти, но зовут о них один раз. */
export async function heardBefore(db: PoolClient, me: Principal, w: ActionWords, key: string): Promise<boolean> {
  const text = textOf(w);
  const found = text ? await find(db, me, w.about) : null;
  return found !== null && sameRequest(await entriesFor(db, 'task', found.taskId), me.userId, markOf(key, text)) !== undefined;
}

/** Без ключа повтор от нового сообщения отличить нечем: те же слова того же человека, пока о них ещё зовут, — повтор. */
async function repeated(db: PoolClient, me: Principal, task: Task, text: string): Promise<boolean> {
  return (await notesOf(db, task.id)).some((n) => n.authorId === me.userId && n.text === text)
    && ringing(db, task, await dangersAbout(db, task.id, text, { resident: false }));
}

/**
 * Поднять тревогу по словам отклонённого действия и вернуть добавку к отказу; null — опасности в них нет, её уже ведёт другая заявка
 * или человек к заявке отношения не имеет. Повтор — это тот же ключ и те же слова: он не зовёт никогда. Всё остальное — новое сообщение,
 * и что в нём нового, решает общее правило (noticeDanger): снятая опасность зовёт заново, о действующей узнаёт только принявший.
 */
export async function keepRefused(db: PoolClient, me: Principal, w: ActionWords, key?: string): Promise<{ text: string; rings: boolean } | null> {
  const text = textOf(w);
  const found = text ? await find(db, me, w.about) : null;
  if (!found) return null;
  await lockHouseIfOver(db, found.taskId);
  const task = await getTaskForUpdate(db, found.taskId);
  if (!task || task.quiet) return null;
  const entries = await entriesFor(db, 'task', task.id);
  if (!found.party && !mayWrite(me, task, entries)) return null;
  const mark = key === undefined ? undefined : markOf(key, text);
  const prior = mark && sameRequest(entries, me.userId, mark);
  if (prior) {
    const kinds = (prior.details.dangerKinds as HazardKind[] | undefined) ?? await dangersAbout(db, task.id, text, { resident: false });
    return await ringing(db, task, kinds) ? { text: HEARD, rings: true } : { text: HEARD_BEFORE, rings: false };
  }
  if (w.closing && await heldElsewhere(db, task, text)) return null;
  if (!mark && await repeated(db, me, task, text)) return { text: HEARD, rings: true };
  // Правят описание целиком: новое в нём — только то, чего в прежнем не было.
  if (!w.said && !newMentions([task.description], text, task.hazard ? [task.hazard] : []).length) return null;
  const who = { orgId: me.orgId, actorId: me.userId };
  const danger = isOver(task) ? await reportDanger(db, who, task, text) : await noticeDanger(db, task, w.said ? { said: text } : { description: text });
  if (!danger) return null;
  const note = await insertNote(db, { orgId: me.orgId, taskId: task.id, authorId: me.userId, kind: 'progress', text });
  const details = { noteId: note.id, refused: true, ...(mark ? { request: mark } : {}), ...danger };
  await record(db, { ...who, action: 'tasks.note', objectType: 'task', objectId: task.id, details });
  return { text: HEARD, rings: true };
}
