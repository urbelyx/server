import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { bodyOptional, schemaFor } from '../../../http/schema.ts';
import type { Principal } from '../../rights/index.ts';
import { once } from '../service/once.ts';

/** Пустое тело там, где договор разрешает его не присылать. */
async function emptyBody(req: FastifyRequest): Promise<void> {
  if (req.body === undefined || req.body === null) req.body = {};
}

export const opts = (operationId: string) => ({
  config: { operationId },
  schema: schemaFor(operationId),
  ...(bodyOptional(operationId) ? { preValidation: emptyBody } : {}),
});

/** Действие от имени вошедшего, один раз на ключ операции (заголовок Idempotency-Key). */
export function acting<T>(ctx: ModuleContext, req: FastifyRequest, operation: string, fn: (db: pg.PoolClient, me: Principal) => Promise<T>) {
  const key = req.headers['idempotency-key'];
  const k = typeof key === 'string' ? key : undefined;
  return inOrg(ctx, req, (db, me) => once(db, me, { key: k, name: operation, body: req.body }, () => fn(db, me)));
}

