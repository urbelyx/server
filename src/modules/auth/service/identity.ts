import type { FastifyRequest } from 'fastify';
import type pg from 'pg';
import { agentForToken } from '../repo/agents.ts';
import { sessionForToken } from '../repo/sessions.ts';
import { hashToken } from './token.ts';

/**
 * Что вход сообщает ядру: организация, сотрудник, номер входа и временный ли пароль.
 * Роли и службы ядро берёт из своей базы. Другой способ входа (например, со вторым шагом)
 * добавляется новой реализацией IdentityProvider, остальной код не меняется.
 */
export interface Identity {
  /** person — сотрудник по паролю; agent — программа-подключение (агент, бот) по ключу организации. */
  kind: 'person' | 'agent';
  /** Роль ключа подключения (agent, messenger). У сотрудника не задана. */
  connectorRole?: string;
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
        ? { kind: 'person', orgId: s.org_id, personId: s.person_id, sessionId: s.session_id, mustChangePassword: s.must_change }
        : null;
    },
  };
}

/** Ключ агента: начинается с `agt_`, выдаётся командой agent-key, хранится только отпечаток. */
export const AGENT_PREFIX = 'agt_';

export function agentIdentityProvider(pool: pg.Pool): IdentityProvider {
  return {
    verify: async (token) => {
      const a = await agentForToken(pool, hashToken(token));
      return a
        ? { kind: 'agent', connectorRole: a.role, orgId: a.org_id, personId: a.agent_id, sessionId: null, mustChangePassword: false }
        : null;
    },
  };
}

/** Вход по умолчанию: ключ агента по приставке, остальные — ключи сотрудников. */
export function defaultIdentityProvider(pool: pg.Pool): IdentityProvider {
  const agent = agentIdentityProvider(pool);
  const person = passwordIdentityProvider(pool);
  return {
    verify: async (token) => (token.startsWith(AGENT_PREFIX) ? await agent.verify(token) : null) ?? person.verify(token),
  };
}

export function bearerToken(request: FastifyRequest): string | null {
  const header = request.headers.authorization;
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 && token.length <= 200 ? token : null;
}
