import type { Queryable } from '../../../db/pool.ts';
import { insertEntry, type JournalEntry } from '../repo/journal.ts';

const ACTION = /^[a-z]+\.[a-z_]+$/;

/** Записать действие в журнал. В details не класть персональные данные — только номера записей. */
export async function record(db: Queryable, entry: JournalEntry): Promise<string> {
  if (!ACTION.test(entry.action)) throw new Error(`Действие журнала вида раздел.действие: ${entry.action}`);
  return insertEntry(db, entry);
}
