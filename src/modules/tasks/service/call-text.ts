// Оператор внешней системы исправил текст записи, по которой у нас уже есть заявка. Повторное чтение той же записи ничего не меняет.
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { newDangers, worseForHouse } from '../../hazard/index.ts';
import { record } from '../../journal/index.ts';
import { additionOf } from '../../outages/index.ts';
import * as repo from '../repo/tasks.ts';
import { seenSourceText } from '../repo/source-text.ts';
import { noticeDanger } from './danger.ts';
import { joinAfterClassify, lockHousesForRecheck } from './emergency.ts';
import { fits, keepCorrection, keptCorrections, shorten, withLine, type Fitted } from './long-text.ts';
import { returnFromOutage } from './outage-link.ts';
import { isOver, lastContinuation } from './report-danger.ts';
import { needsRematch, rematch } from './outage-move.ts';

/** В журнал идёт только отпечаток: текста обращения там быть не должно. */
export const print = (text: string) => createHash('sha256').update(text.trim()).digest('hex').slice(0, 16);

export type NewTaskFor = (closed: repo.Task) => Promise<string>;

const FIXED = 'Запись звонка исправлена, полный текст в ходе заявки.';

/**
 * Новый текст виден в заявке: заменяет прежний, а если описание правил человек — добавляется к нему. full — всё вместе, какой бы длины
 * ни вышло: по нему решают; в описании — сколько поместится, остальное (rest) — в ходе заявки.
 */
function merged(task: repo.Task, text: string, seen: string): Fitted & { full: string } {
  const now = task.description?.trim() ?? '';
  // Описание длинной записи программа сократила сама: человек его не правил.
  const ours = print(now) === seen || (!fits(task.originalText) && now === shorten(task.originalText!));
  if (!now || ours) return { full: text, ...withLine(null, text) };
  const line = `Исправлено в записи звонка: ${text}`;
  const f = withLine(now, line, FIXED);
  return { full: `${now}\n${line}`, description: f.description, rest: f.rest && text };
}

async function saveMerged(db: PoolClient, task: repo.Task, m: Fitted): Promise<void> {
  await repo.setTextFields(db, task.id, task.address, m.description);
  if (m.rest) await keepCorrection(db, task, m.rest);
}

/** Что запись звонка уже говорила об этой заявке, кроме описания. */
export const saidBefore = async (db: PoolClient, task: repo.Task) => [task.originalText, ...(await keptCorrections(db, task.id))].filter(Boolean).join('\n') || null;

/**
 * Возвращает true, если текст записи новый. Заявка уже закрыта, а в новом тексте новая опасность — заводится новая заявка (reopen):
 * закрытую никто не увидит.
 */
export async function callTextChanged(
  db: PoolClient, w: { orgId: string; actorId: string }, before: repo.Task, input: string | null, reopen: NewTaskFor | null,
): Promise<boolean> {
  const text = input?.trim();
  if (!text || before.quiet || (await seenPrint(db, before)) === print(text)) return false;
  // Дом занимается раньше задачи — в том же порядке, что у нового обращения.
  await lockHousesForRecheck(db, [before.address.houseId ?? null]);
  const task = (await repo.getTaskForUpdate(db, before.id))!;
  const seen = await seenPrint(db, task);
  // Первый текст этой заявки не сохранён: отличие от описания ещё не значит, что оператор что-то дописал.
  const unknown = seen === null && !newDangers([task.description], text).length;
  if (task.quiet || unknown || seen === print(text)) return false;
  const log = (details: object) => record(db, {
    ...w, action: 'tasks.edit', objectType: 'task', objectId: task.id, details: { sourceText: print(text), ...details },
  });
  const byOutage = task.status === 'closed' && task.outage?.link === 'linked';
  if (reopen && byOutage) return outageTextChanged(db, w, task, text, seen ?? '', log);
  if (isOver(task)) {
    const next = await lastContinuation(db, task.id);
    if (next && !isOver(next)) {
      // Продолжение ещё открыто: исправленная запись — это его текст, вторая заявка о том же не нужна.
      await log({ changes: [] });
      return callTextChanged(db, w, next, continuedText(task.number, text), null);
    }
    const again = reopen && newDangers([task.description, await saidBefore(db, task), next && (await saidBefore(db, next))], text).length > 0;
    await log({ changes: [], ...(again ? { continuedAs: await reopen(task) } : {}) });
    return Boolean(again);
  }
  const now = merged(task, text, seen ?? '');
  const description = now.full;
  const heard = await saidBefore(db, task);
  const danger = await noticeDanger(db, task, { description: text, before: heard, source: 'call' });
  await saveMerged(db, task, now);
  // Ждёт проверки связи с отключением: по новым словам связь проверяется заново.
  const waiting = needsRematch(task, task.address, description);
  if (waiting) await rematch(db, { orgId: w.orgId, userId: w.actorId }, { ...task, hazard: danger?.hazard ?? task.hazard, emergency: danger !== null || task.emergency }, task.address, description);
  await log({ changes: CHANGED, ...(danger ?? {}) });
  if (danger && !waiting) await joinKnownAlarm(db, w, task, text, heard);
  return true;
}

/** О той же опасности в том же месте дома уже могут знать. Дом занят. */
async function joinKnownAlarm(db: PoolClient, w: { orgId: string; actorId: string }, task: repo.Task, text: string, before: string | null): Promise<void> {
  const { houseId } = task.address;
  if (houseId) await joinAfterClassify(db, { orgId: w.orgId, userId: w.actorId }, { id: task.id, houseId, worse: worseForHouse(text, [task.description, before]) });
}

/** Текст заявки, которой продолжили закрытую. */
export const continuedText = (closed: number, text: string) => `Дополнение к заявке №${closed}: ${text}`;

const CHANGED = [{ field: 'description', from: null, to: null }];

/**
 * Обращение закрыто отключением, а запись исправили: то же обращение возвращается, если в новых словах опасность, своя неисправность
 * или другой ресурс, а непонятное ждёт диспетчера. Работу внешняя система закончила сама (reopen не дан) — не возвращается.
 */
async function outageTextChanged(
  db: PoolClient, w: { orgId: string; actorId: string }, task: repo.Task, text: string, seen: string, log: (d: object) => Promise<unknown>,
): Promise<boolean> {
  const before = await saidBefore(db, task);
  const dangerous = newDangers([task.description, before], text).length > 0;
  await saveMerged(db, task, merged(task, text, seen));
  await returnFromOutage(db, w.actorId, task.id, { about: additionOf(text, false, task.address.text), danger: dangerous });
  const danger = dangerous ? await noticeDanger(db, task, { description: text, before, source: 'call' }) : null;
  await log({ changes: CHANGED, ...(danger ?? {}) });
  if (danger) await joinKnownAlarm(db, w, task, text, before);
  return true;
}

async function seenPrint(db: PoolClient, task: repo.Task): Promise<string | null> {
  return (await seenSourceText(db, task.id)) ?? (task.originalText === null ? null : print(task.originalText));
}
