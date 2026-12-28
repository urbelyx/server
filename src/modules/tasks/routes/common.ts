import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { bodyOptional, schemaFor } from '../../../http/schema.ts';
import { fromDbError, HttpError } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { once, type Again } from '../service/once.ts';
import { HEARD, keepRefused, type ActionWords } from '../service/refused-words.ts';

/** Пустое тело там, где договор разрешает его не присылать. */
async function emptyBody(req: FastifyRequest): Promise<void> {
  if (req.body === undefined || req.body === null) req.body = {};
}

export const opts = (operationId: string) => ({
  config: { operationId },
  schema: schemaFor(operationId),
  ...(bodyOptional(operationId) ? { preValidation: emptyBody } : {}),
});

export interface Acting<T> {
  /** Слова к действию: действие отклонят — об опасности из них всё равно узнают (refused-words.ts). */
  words?: ActionWords;
  /** Как ответить на повтор, если сохранять сам ответ нельзя (once.ts). */
  again?: Again<T>;
}

/** Действие от имени вошедшего, один раз на ключ операции (заголовок Idempotency-Key). */
export async function acting<T>(
  ctx: ModuleContext, req: FastifyRequest, operation: string, fn: (db: pg.PoolClient, me: Principal) => Promise<T>, more: Acting<T> = {},
): Promise<T> {
  const key = req.headers['idempotency-key'];
  const k = typeof key === 'string' ? key : undefined;
  const { words, again } = more;
  try {
    return await inOrg(ctx, req, (db, me) => once(db, me, { key: k, name: operation, body: req.body, again }, () => fn(db, me)));
  } catch (e) {
    const refusal = e instanceof HttpError ? e : fromDbError(e);
    // Отказ откатил транзакцию вместе со словами, поэтому тревога по ним — отдельной.
    if (!words || !refusal || !(await inOrg(ctx, req, (db, me) => keepRefused(db, me, words)))) throw e;
    throw Object.assign(new HttpError(refusal.status, refusal.code, `${refusal.message}. ${HEARD}`), { dangerHeard: true as const });
  }
}

