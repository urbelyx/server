import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { inOrg, type ModuleContext } from '../../../http/context.ts';
import { bodyOptional, schemaFor } from '../../../http/schema.ts';
import { fromDbError, HttpError } from '../../../http/errors.ts';
import type { Principal } from '../../rights/index.ts';
import { once, type Again } from '../service/once.ts';
import { withHeard } from '../service/heard.ts';
import { heardBefore, keepRefused, type ActionWords } from '../service/refused-words.ts';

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

function keyOf(req: FastifyRequest): string | undefined {
  const key = req.headers['idempotency-key'];
  return typeof key === 'string' ? key : undefined;
}

/** Действие от имени вошедшего, один раз на ключ операции (заголовок Idempotency-Key). */
export async function acting<T>(
  ctx: ModuleContext, req: FastifyRequest, operation: string, fn: (db: pg.PoolClient, me: Principal) => Promise<T>, more: Acting<T> = {},
): Promise<T> {
  const k = keyOf(req);
  const { words, again } = more;
  try {
    return await inOrg(ctx, req, async (db, me) => {
      const run = () => once(db, me, { key: k, name: operation, body: req.body, again }, () => fn(db, me));
      return words && k && (await heardBefore(db, me, words, k)) ? withHeard((words.said ?? words.description)!, run) : run();
    });
  } catch (e) {
    throw words ? await hearRefused(ctx, req, e, words) : e;
  }
}

/** Отказ откатил транзакцию вместе со словами, поэтому тревога по ним — отдельной. Возвращает отказ, который увидит человек. */
export async function hearRefused(ctx: ModuleContext, req: FastifyRequest, e: unknown, words: ActionWords, key?: string): Promise<unknown> {
  const refusal = e instanceof HttpError ? e : fromDbError(e);
  const heard = refusal && (await hear(ctx, req, words, key));
  if (!heard) return e;
  return Object.assign(new HttpError(refusal.status, refusal.code, `${refusal.message}. ${heard.text}`), heard.rings ? { dangerHeard: true as const } : {});
}

/** Сохранить слова об опасности из отклонённого действия (refused-words.ts). key — чем узнать повтор, если ключ операции не прислали. */
export const hear = (ctx: ModuleContext, req: FastifyRequest, words: ActionWords, key?: string) =>
  inOrg(ctx, req, (db, me) => keepRefused(db, me, words, keyOf(req) ?? key));
