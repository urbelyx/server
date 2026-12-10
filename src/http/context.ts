import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { withOrg } from '../db/pool.ts';
import type { Principal } from '../modules/rights/index.ts';

/** Что получают модули с запросами: подключение к базе. Без базы запросы с данными отвечают ошибкой. */
export interface ModuleContext {
  pool: pg.Pool | null;
}

/** Выполнить работу от имени организации вошедшего: база видит только её строки. */
export async function inOrg<T>(
  ctx: ModuleContext,
  request: FastifyRequest,
  fn: (db: pg.PoolClient, me: Principal) => Promise<T>,
): Promise<T> {
  if (!ctx.pool) throw new Error('База не подключена');
  const me = request.principal!;
  return withOrg(ctx.pool, me.orgId, (db) => fn(db, me));
}
