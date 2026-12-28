// Слова, которые в описание заявки не помещаются: полностью — записью в ходе заявки, описание остаётся в пределах базы.
// Длину считаем знаками, как база: у редких знаков (эмодзи) length в программе вдвое больше.
import type { PoolClient } from 'pg';
import { insertNote, notesOf } from '../repo/notes.ts';
import type { Task } from '../repo/tasks.ts';

/** Предел описания заявки и одной записи хода (check в базе). */
const LIMIT = 2000;
const CUT = '… Полный текст в ходе заявки.';
const CORRECTED = 'Исправлено в записи звонка';

const signs = (s: string) => [...s];
export const fits = (text: string | null): boolean => !text || signs(text).length <= LIMIT;

/** Начало длинного текста с пометкой, где он целиком. reserve — место, которое займёт дописанное после. */
export function shorten(text: string, reserve = 0): string {
  const room = LIMIT - reserve;
  const all = signs(text);
  return all.length <= room ? text : all.slice(0, room - signs(CUT).length).join('') + CUT;
}

/** Описание и то, что в него не вошло. */
export interface Fitted {
  description: string;
  rest: string | null;
}

/** К описанию добавляется строка. Не помещается — прежние слова не трогаем, а строка идёт в ход заявки; mark — короткая пометка о ней. */
export function withLine(now: string | null, line: string, mark = ''): Fitted {
  const kept = now ?? '';
  const full = kept ? `${kept}\n${line}` : line;
  if (fits(full)) return { description: full, rest: null };
  if (!kept) return { description: shorten(line), rest: line };
  const marked = `${kept}\n${mark}`;
  return { description: mark && !kept.split('\n').includes(mark) && fits(marked) ? marked : kept, rest: line };
}

/** Частей может быть несколько: они подписаны, вместе дают исходный текст знак в знак. Пишет программа, автора нет. */
export async function keepWhole(db: PoolClient, task: Pick<Task, 'orgId' | 'id'>, label: string, text: string): Promise<void> {
  const all = signs(text);
  // Место под «(10 из 12): ».
  const size = LIMIT - signs(label).length - 20;
  const parts = Math.ceil(all.length / size);
  for (let i = 0; i < parts; i += 1) {
    const title = parts > 1 ? `${label} (${i + 1} из ${parts})` : label;
    const part = all.slice(i * size, (i + 1) * size).join('');
    await insertNote(db, { orgId: task.orgId, taskId: task.id, authorId: null, kind: 'progress', text: `${title}: ${part}` });
  }
}

export const keepCorrection = (db: PoolClient, task: Pick<Task, 'orgId' | 'id'>, text: string): Promise<void> => keepWhole(db, task, CORRECTED, text);

const PART = new RegExp(`^${CORRECTED}(?: \\((\\d+) из \\d+\\))?: `, 'u');

/** Исправления записи звонка, которые не вошли в описание: об опасности из них люди уже знают. */
export async function keptCorrections(db: PoolClient, taskId: string): Promise<string[]> {
  const notes = (await notesOf(db, taskId)).filter((n) => n.authorId === null && PART.test(n.text));
  // Записи одного исправления сделаны в один миг, их порядок — в подписи.
  const at = (n: { createdAt: string }) => new Date(n.createdAt).getTime();
  const no = (text: string) => Number(PART.exec(text)?.[1] ?? 1);
  const whole = new Map<number, string>();
  for (const n of notes.sort((a, b) => at(a) - at(b) || no(a.text) - no(b.text))) whole.set(at(n), (whole.get(at(n)) ?? '') + n.text.replace(PART, ''));
  return [...whole.values()];
}
