// Действие отклонили, а в словах к нему назвали опасность. Отказ в действии слов не отменяет: запись остаётся, людей зовём.
import type { PoolClient } from 'pg';
import { newMentions } from '../../hazard/index.ts';
import { entriesFor, record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getHandover } from '../repo/handovers.ts';
import { insertNote, notesOf } from '../repo/notes.ts';
import { offerOf } from '../repo/offers.ts';
import { getReport } from '../repo/reports.ts';
import { getTaskForUpdate, type Task } from '../repo/tasks.ts';
import { allows, canHandOver, settlesHandovers } from './access.ts';
import { dangersAbout, noticeDanger, type Danger } from './danger.ts';
import { lastAssignment } from './report-assignment.ts';
import { isOver, lastContinuation, lockHouseIfOver, reportDanger } from './report-danger.ts';

/** Слова к действию и то, о чём они: заявка, передача или отчёт. */
export interface ActionWords {
  about: { taskId: string; offerId?: string } | { handoverId: string } | { reportId: string };
  said?: string | null;
  /** Новое описание заявки целиком: опасность ищется только в том, чего раньше не было. */
  description?: string | null;
}

/** Добавка к отказу: человек видит, что действия не было, но об опасности уже знают. */
export const HEARD = 'Слова об опасности сохранены в заявке, сигнал об аварии отправлен';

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
async function mayWrite(db: PoolClient, me: Principal, task: Task): Promise<boolean> {
  return WRITES.some((p) => allows(me, p, task)) || lastAssignment(await entriesFor(db, 'task', task.id), me.userId) !== null;
}

/** Опасность в словах есть, и по этой заявке (или по той, что её продолжила) об этих же словах уже зовут. */
async function alreadyHeard(db: PoolClient, me: Principal, task: Task, text: string): Promise<boolean> {
  const active = task.emergency || (isOver(task) && ((await lastContinuation(db, task.id))?.emergency ?? false));
  return active && (await notesOf(db, task.id)).some((n) => n.authorId === me.userId && n.text === text);
}

async function named(db: PoolClient, task: Task, w: ActionWords): Promise<string | null> {
  const text = (w.said ?? w.description)?.trim();
  if (!text) return null;
  if (w.said) return (await dangersAbout(db, task.id, text, { resident: false })).length ? text : null;
  return newMentions([task.description], text, task.hazard ? [task.hazard] : []).length ? text : null;
}

/** Поднять тревогу по словам отклонённого действия. false — опасности в них нет или человек к заявке отношения не имеет. */
export async function keepRefused(db: PoolClient, me: Principal, w: ActionWords): Promise<boolean> {
  if (!(w.said ?? w.description)?.trim()) return false;
  const found = await find(db, me, w.about);
  if (!found) return false;
  await lockHouseIfOver(db, found.taskId);
  const task = await getTaskForUpdate(db, found.taskId);
  if (!task || task.quiet || !(found.party || (await mayWrite(db, me, task)))) return false;
  const text = await named(db, task, w);
  if (!text) return false;
  if (await alreadyHeard(db, me, task, text)) return true;
  const who = { orgId: me.orgId, actorId: me.userId };
  const danger: Danger | { continuedAs: string } | null = isOver(task) ? await reportDanger(db, who, task, text) : await noticeDanger(db, task, { said: text });
  if (!danger) return false;
  const note = await insertNote(db, { orgId: me.orgId, taskId: task.id, authorId: me.userId, kind: 'progress', text });
  await record(db, { ...who, action: 'tasks.note', objectType: 'task', objectId: task.id, details: { noteId: note.id, refused: true, ...danger } });
  return true;
}
