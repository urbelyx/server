import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as creds from '../repo/credentials.ts';
import { insertLoginEvent, setCreatedIp } from '../repo/security.ts';
import { insertSession } from '../repo/sessions.ts';
import { burnTime, verifyPassword } from './password.ts';
import { expiresAt, newToken, type Client } from './token.ts';

export interface LoginInput {
  login: string;
  password: string;
  client: Client;
}

export interface SessionOut {
  token: string;
  expiresAt: string;
  mustChangePassword: boolean;
}

const wrong = () => new HttpError(401, 'invalid_credentials', 'Неверный логин или пароль');
const locked = () => new HttpError(429, 'locked', 'Вход временно закрыт после неверных попыток. Попробуйте через 15 минут');

/**
 * Вход: неизвестный логин, неверный пароль и неактивный сотрудник дают одинаковый ответ.
 * Попытка по известному логину пишется в журнал попыток с адресом (хранится 30 дней).
 */
export async function login(pool: pg.Pool, input: LoginInput, ip: string | null = null): Promise<SessionOut> {
  const login = input.login.trim().toLowerCase();
  const c = await creds.credentialForLogin(pool, login);
  if (!c) {
    await burnTime(input.password);
    throw wrong();
  }
  const attempt = { orgId: c.org_id, personId: c.person_id, client: input.client, ip };
  if (c.locked_until && c.locked_until > new Date()) {
    await withOrg(pool, c.org_id, (db) => insertLoginEvent(db, { ...attempt, result: 'locked' }));
    throw locked();
  }
  const ok = (await verifyPassword(input.password, c.password_hash)) && c.active;
  return withOrg(pool, c.org_id, async (db) => {
    const entry = { orgId: c.org_id, actorId: c.person_id, objectType: 'person', objectId: c.person_id };
    await insertLoginEvent(db, { ...attempt, result: ok ? 'success' : 'wrong_password' });
    if (!ok) {
      await creds.registerFailure(db, c.person_id);
      await record(db, { ...entry, action: 'auth.login_failed', details: {} });
      return null;
    }
    await creds.registerSuccess(db, c.person_id);
    const { token, hash } = newToken();
    const until = expiresAt(input.client);
    await insertSession(db, { orgId: c.org_id, personId: c.person_id, hash, client: input.client, expiresAt: until });
    await setCreatedIp(db, hash, ip);
    await record(db, { ...entry, action: 'auth.login', details: { client: input.client } });
    return { token, expiresAt: until, mustChangePassword: c.must_change };
  }).then((s) => s ?? Promise.reject(wrong()));
}
