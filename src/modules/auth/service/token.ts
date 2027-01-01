import { createHash, randomBytes } from 'node:crypto';

/** Ключ входа: 32 случайных байта. В базе хранится только его SHA-256. */
export function newToken(): { token: string; hash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

export const hashToken = (token: string): Buffer => createHash('sha256').update(token).digest();

/** Панель: смена 12 часов и запас на пересменку, чтобы вход не кончился посреди смены. */
const TTL_HOURS = { web: 14, android: 24 * 30 } as const;
export type Client = keyof typeof TTL_HOURS;

export function expiresAt(client: Client, now = new Date()): string {
  return new Date(now.getTime() + TTL_HOURS[client] * 3600_000).toISOString();
}
