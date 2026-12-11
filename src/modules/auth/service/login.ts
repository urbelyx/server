import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as creds from '../repo/credentials.ts';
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

/** Вход: неизвестный логин, неверный пароль и неактивный сотрудник дают одинаковый ответ. */
export async function login(pool: pg.Pool, input: LoginInput): Promise<SessionOut> {
  const login = input.login.trim().toLowerCase();
  const c = await creds.credentialForLogin(pool, login);
  if (!c) {
    await burnTime(input.password);
    throw wrong();
  }
  if (c.locked_until && c.locked_until > new Date()) throw locked();
  const ok = (await verifyPassword(input.password, c.password_hash)) && c.active;
  return withOrg(pool, c.org_id, async (db) => {
    const entry = { orgId: c.org_id, actorId: c.person_id, objectType: 'person', objectId: c.person_id };
    if (!ok) {
      await creds.registerFailure(db, c.person_id);
      await record(db, { ...entry, action: 'auth.login_failed', details: {} });
      return null;
    }
    await creds.registerSuccess(db, c.person_id);
    const { token, hash } = newToken();
    const until = expiresAt(input.client);
    await insertSession(db, { orgId: c.org_id, personId: c.person_id, hash, client: input.client, expiresAt: until });
    await record(db, { ...entry, action: 'auth.login', details: { client: input.client } });
    return { token, expiresAt: until, mustChangePassword: c.must_change };
  }).then((s) => s ?? Promise.reject(wrong()));
}
