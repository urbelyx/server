import type { FastifyRequest } from 'fastify';

/**
 * Способ входа ещё не выбран (пароль, код, второй фактор). Ядро зависит только от этого вида:
 * по ключу из заголовка способ входа говорит, какая организация и какой у человека идентификатор.
 * Роли и службы ядро берёт из своей базы, а не от способа входа.
 */
export interface Identity {
  orgId: string;
  subject: string;
}

export interface IdentityProvider {
  verify(token: string): Promise<Identity | null>;
}

/** Пока способа входа нет: никого не пускает. */
export const noIdentityProvider: IdentityProvider = { verify: async () => null };

export function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}
