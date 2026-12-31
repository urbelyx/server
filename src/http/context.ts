import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withOrgRetry } from '../db/pool.ts';
import type { Principal } from '../modules/rights/index.ts';

/** Что получают модули с запросами: подключение к базе. Без базы запросы с данными отвечают ошибкой. */
export interface ModuleContext {
  pool: pg.Pool | null;
  /** Ядро останавливается: запросы, которые ждут работы для бота и помощника, отвечают сразу. */
  stopping?: AbortSignal;
}

/**
 * Выполнить работу от имени организации вошедшего: база видит только её строки. Прерванная базой работа повторяется с начала,
 * поэтому снаружи базы в ней ничего не менять, кроме файла с тем же именем.
 */
export async function inOrg<T>(
  ctx: ModuleContext,
  request: FastifyRequest,
  fn: (db: pg.PoolClient, me: Principal) => Promise<T>,
): Promise<T> {
  if (!ctx.pool) throw new Error('База не подключена');
  const me = request.principal!;
  return withOrgRetry(ctx.pool, me.orgId, async (db) => {
    // Сумму долга из задачи отдаёт сама база (FIELD_WORK_JSON), и только после этой отметки: забыли её — сумма скрыта, а не видна.
    if (request.seesDebts) await db.query(`select set_config('app.sees_debts', 'yes', true)`);
    return fn(db, me);
  });
}
