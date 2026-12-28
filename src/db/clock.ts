import type { Queryable } from './pool.ts';

/**
 * «Сейчас» по часам базы, до миллисекунд вниз. Сроки, которые база потом сверяет со своими часами, начинать только отсюда:
 * часы ядра могут спешить, и только что данное полномочие оказалось бы ещё не начавшимся.
 */
export async function dbNow(db: Queryable): Promise<string> {
  const { rows } = await db.query<{ now: Date }>('select clock_timestamp() as now');
  return rows[0]!.now.toISOString();
}
