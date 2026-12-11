import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { sessionForToken } from '../repo/sessions.ts';
import { hashToken } from './token.ts';

/**
 * Что вход сообщает ядру: организация, сотрудник, номер входа и временный ли пароль.
 * Роли и службы ядро берёт из своей базы. Другой способ входа (например, со вторым шагом)
 * добавляется новой реализацией IdentityProvider, остальной код не меняется.
 */
export interface Identity {
  orgId: string;
  personId: string;
  sessionId: string | null;
  mustChangePassword: boolean;
}

export interface IdentityProvider {
  verify(token: string): Promise<Identity | null>;
}

export const noIdentityProvider: IdentityProvider = { verify: async () => null };

/** Вход по логину и паролю: ключ из POST /auth/login. */
export function passwordIdentityProvider(pool: pg.Pool): IdentityProvider {
  return {
    verify: async (token) => {
      const s = await sessionForToken(pool, hashToken(token));
      return s
        ? { orgId: s.org_id, personId: s.person_id, sessionId: s.session_id, mustChangePassword: s.must_change }
        : null;
    },
  };
}

export function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 && token.length <= 200 ? token : null;
}
