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

/**
 * Часы агента могли уйти вперёд, а время чтения позже приёма не бывает: запись «из будущего» ядро потом не дало бы исправить,
 * и не заметило бы, что чтение встало. Метка полного списка у всех его частей остаётся прежней.
 */
export function received<B extends BatchMeta>(batch: B): B {
  if (Date.parse(batch.readAt) <= Date.now()) return batch;
  const list = batch.full || 'period' in batch;
  return { ...batch, cursor: list ? fullMark(batch) : batch.cursor, readAt: new Date().toISOString() };
}

/**
 * Принятое раньше прочитано позже пришедшего. Чтение «из будущего» не считается: часы сервера спешили, потом их поправили назад,
 * и иначе все исправления до той минуты пропали бы. То же правило в запросах — `cur.read_at > now()`.
 */
export const isNewer = (accepted: string, readAt: string): boolean => Date.parse(accepted) > Date.parse(readAt) && Date.parse(accepted) <= Date.now();

/**
 * Записи отказывают, только если дело в ней самой: значение не принимает база (классы 22 и 23). Взаимная блокировка, тайм-аут, нехватка
 * места — беда общая, и отказ здесь означал бы потерянный звонок: агент запись повторно не пришлёт. Прерванную встречным действием пачку
 * (interrupted, у него бывает и класс 23: сигнал в тот же миг завёл сосед) ядро повторяет само целиком (withOrgRetry; у звонков — их часть):
 * дома и номера заявок, занятые прежними записями, иначе остались бы за ней. Остальное пришлёт снова агент.
 */
function reason(err: unknown): { code: string; message: string } {
  if (err instanceof HttpError) return { code: err.code, message: err.message };
  if (interrupted(err)) throw err;
  const pgCode = String((err as { code?: string })?.code ?? '');
  if (/^2[23]/.test(pgCode)) return { code: 'invalid', message: `Запись не принята базой (${pgCode})` };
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
  /** С какого места большой пачки начинается эта часть: по нему названа запись без номера. */
  from = 0,
  /** Что сделать с отвергнутой записью: агент её не повторит. Не вышло и это — остаётся номер в rejected. */
  refused?: (raw: unknown) => Promise<void>,
): Promise<BatchResult> {
  const refuse = async (raw: unknown, why: BatchResult['rejected'][number]) => {
    r.rejected.push(why);
    if (refused) await inSavepoint(db, async () => { await refused(raw); return 'unchanged'; }).catch(reason);
  };
  const r: BatchResult = { received: items.length, created: 0, updated: 0, unchanged: 0, rejected: [] };
  for (const [i, raw] of items.entries()) {
    const ext = (raw as { externalId?: unknown; accountExternalId?: unknown }) ?? {};
    const fallbackId = String(typeof ext.externalId === 'string' ? ext.externalId : (ext.accountExternalId ?? `#${from + i}`));
    const invalid = checkItem(schemaName, raw);
    if (invalid) {
      await refuse(raw, { externalId: fallbackId.slice(0, 64), code: 'invalid', message: invalid });
      continue;
    }
    try {
      r[await inSavepoint(db, () => apply(raw as T))] += 1;
    } catch (err) {
      await refuse(raw, { externalId: idOf(raw as T), ...reason(err) });
    }
  }
  return r;
}
