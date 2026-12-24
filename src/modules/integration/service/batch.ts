// Общий разбор пачки: по записи, каждая в своей точке отката, итог в форме BatchResult договора.
import type { PoolClient } from 'pg';
import { interrupted } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { checkItem } from './validate.ts';

export type Outcome = 'created' | 'updated' | 'unchanged';

export interface BatchResult {
  received: number;
  created: number;
  updated: number;
  unchanged: number;
  deactivated?: number;
  rejected: { externalId: string; code: string; message?: string }[];
}

export interface BatchMeta {
  connector: string;
  readAt: string;
  queryVersion?: string;
  cursor?: string | null;
  full?: boolean;
  fullEnd?: boolean;
}

/** Метка полного списка: одна на все его части. */
export const fullMark = (m: BatchMeta): string => m.cursor ?? m.readAt;

const pgCode = (err: unknown) => (err as { code?: string })?.code;

/**
 * Запись, прерванную базой из-за встречного действия, отклонять нельзя: агент её повторно не пришлёт, и обращение пропало бы.
 * Повторяется вся пачка (inOrg): дома и номера заявок, занятые прежними записями, иначе остались бы за ней.
 */
function reason(err: unknown): { code: string; message: string } {
  if (err instanceof HttpError) return { code: err.code, message: err.message };
  if (pgCode(err) && !interrupted(err)) return { code: 'invalid', message: `Запись не принята базой (${pgCode(err)})` };
  throw err;
}

/** Одна запись в своей точке отката. */
async function inSavepoint(db: PoolClient, apply: () => Promise<Outcome>): Promise<Outcome> {
  await db.query('savepoint item');
  try {
    const outcome = await apply();
    await db.query('release savepoint item');
    return outcome;
  } catch (err) {
    await db.query('rollback to savepoint item');
    throw err;
  }
}

/**
 * Разобрать записи по одной. Неверная по форме или не принятая базой запись попадает в rejected,
 * остальные принимаются. Ошибки самой программы (не данных) прерывают пачку целиком: агент пришлёт её снова.
 */
export async function eachItem<T>(
  db: PoolClient,
  items: unknown[],
  schemaName: string,
  idOf: (item: T) => string,
  apply: (item: T) => Promise<Outcome>,
): Promise<BatchResult> {
  const r: BatchResult = { received: items.length, created: 0, updated: 0, unchanged: 0, rejected: [] };
  for (const [i, raw] of items.entries()) {
    const ext = (raw as { externalId?: unknown; accountExternalId?: unknown }) ?? {};
    const fallbackId = String(typeof ext.externalId === 'string' ? ext.externalId : (ext.accountExternalId ?? `#${i}`));
    const invalid = checkItem(schemaName, raw);
    if (invalid) {
      r.rejected.push({ externalId: fallbackId.slice(0, 64), code: 'invalid', message: invalid });
      continue;
    }
    try {
      r[await inSavepoint(db, () => apply(raw as T))] += 1;
    } catch (err) {
      r.rejected.push({ externalId: idOf(raw as T), ...reason(err) });
    }
  }
  return r;
}
