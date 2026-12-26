import type { Queryable } from './pool.ts';

/**
 * Сделать часть работы в своей точке отката. Сбой отменяет только её: остальное в этой транзакции остаётся.
 * Возвращает, получилось ли. В журнал — где сбой и его код, без данных. Обрыв связи с базой не прячем.
 */
export async function apart(db: Queryable, where: string, work: () => Promise<unknown>): Promise<boolean> {
  await db.query('savepoint apart');
  try {
    await work();
    await db.query('release savepoint apart');
    return true;
  } catch (err) {
    await db.query('rollback to savepoint apart');
    const e = err as { name?: string; code?: string };
    process.stderr.write(`Сбой: ${where} (${e.code ?? e.name ?? 'ошибка'})\n`);
    return false;
  }
}
