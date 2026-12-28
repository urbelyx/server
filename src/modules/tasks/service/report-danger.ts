// Опасность в словах отчёта с телефона: текст отчёта, «Сделал другое», заключение, причина отказа.
// Отчёт мог быть написан до «Авария устранена» — тревога всё равно поднимается, решает человек.
import type { PoolClient } from 'pg';
import type { HazardKind } from '../../hazard/index.ts';
import { entriesFor, record } from '../../journal/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import { insertNote } from '../repo/notes.ts';
import * as repo from '../repo/tasks.ts';
import { dangersAbout, noticeDanger, type Danger } from './danger.ts';
import { lockHousesForRecheck } from './emergency.ts';
import { wasHeard } from './heard.ts';
import { insertPlanned, resolveService } from './insert.ts';
import { dueAt } from './rules.ts';

const DAY_MIN = 24 * 60;
export const isOver = (task: repo.Task) => task.status === 'closed' || task.status === 'cancelled';

/** Дом занимается раньше задачи — в том же порядке, что у нового обращения. Нужен, только если заявку придётся продолжить новой. */
export async function lockHouseIfOver(db: PoolClient, taskId: string): Promise<void> {
  const task = await repo.getTask(db, taskId);
  if (task && isOver(task)) await lockHousesForRecheck(db, [task.address.houseId ?? null]);
}

interface Who {
  orgId: string;
  actorId: string;
}

/** Последняя заявка, которой уже продолжили эту, в любом состоянии. */
export async function lastContinuation(db: PoolClient, taskId: string): Promise<repo.Task | null> {
  const ids = (await entriesFor(db, 'task', taskId)).map((e) => e.details.continuedAs).filter((id) => typeof id === 'string');
  return ids.length ? repo.getTaskForUpdate(db, ids.at(-1)!) : null;
}

/** Она же, если ещё открыта. */
async function continuation(db: PoolClient, taskId: string): Promise<repo.Task | null> {
  const next = await lastContinuation(db, taskId);
  return next && !isOver(next) ? next : null;
}

/** Слова видны в новой заявке записью, тревога — по её же правилам. */
async function addTo(db: PoolClient, w: Who, next: repo.Task, said: string): Promise<void> {
  const note = await insertNote(db, { orgId: w.orgId, taskId: next.id, authorId: w.actorId, kind: 'progress', text: said.trim() });
  const danger = await noticeDanger(db, next, { said, source: 'report' });
  await record(db, { ...w, action: 'tasks.note', objectType: 'task', objectId: next.id, details: { noteId: note.id, ...(danger ?? {}) } });
}

async function startNew(db: PoolClient, w: Who, over: repo.Task, said: string, hazard: HazardKind): Promise<string> {
  const wt = over.workTypeId ? await getWorkType(db, over.workTypeId) : null;
  const now = new Date();
  return insertPlanned(db, w.orgId, w.actorId, {
    workTypeId: wt?.id ?? null, service: await resolveService(db, over.serviceId), title: over.title,
    description: `Из отчёта по заявке №${over.number}: ${said.trim()}`, address: over.address, applicantPhone: over.applicantPhone,
    source: { kind: 'manual', externalId: null }, dueAt: dueAt(now, wt?.dueMinutes ?? DAY_MIN), receivedAt: now.toISOString(), externalDueAt: null,
    originalText: said.trim(), hazard, fromReport: true,
  });
}

/**
 * Сведения для записи журнала об этих словах. Задача уже занята. Закрытую или отменённую заявку никто не увидит, а статус её отчёт
 * не меняет: опасность заводит новую заявку со ссылкой на прежнюю, следующие слова идут в неё же, пока она открыта.
 */
export async function reportDanger(
  db: PoolClient, w: Who, task: repo.Task, said: string | null | undefined,
): Promise<Danger | { continuedAs: string } | null> {
  if (!said?.trim()) return null;
  if (!isOver(task)) return noticeDanger(db, task, { said, source: 'report' });
  if (task.quiet || wasHeard(said)) return null;
  const kinds = await dangersAbout(db, task.id, said, { resident: false });
  if (!kinds.length) return null;
  const open = await continuation(db, task.id);
  if (!open) return { continuedAs: await startNew(db, w, task, said, kinds[0]!) };
  await addTo(db, w, open, said);
  return { continuedAs: open.id };
}
