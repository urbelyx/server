import type { Queryable } from '../../../db/pool.ts';
import { deputyServices } from '../../rights/index.ts';
import { insertEntry, type JournalEntry } from '../repo/journal.ts';

const ACTION = /^[a-z]+\.[a-z_]+$/;

/** Записать действие в журнал. Заместителю сама добавляет details.deputyIn — где он замещает. В details не класть персональные данные — только номера записей. */
export async function record(db: Queryable, entry: JournalEntry): Promise<string> {
  if (!ACTION.test(entry.action)) throw new Error(`Действие журнала вида раздел.действие: ${entry.action}`);
  const deputyIn = deputyServices(entry.actorId);
  return insertEntry(db, deputyIn.length ? { ...entry, details: { ...entry.details, deputyIn } } : entry);
}
