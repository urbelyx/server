import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as creds from '../repo/credentials.ts';
import { insertLoginEvent, setCreatedIp } from '../repo/security.ts';
import { insertSession } from '../repo/sessions.ts';
import { burnTime, verifyPassword } from './password.ts';
import { checkAtLogin, mustSetUp, type CodeCheck } from './second-factor.ts';
import { expiresAt, newToken, type Client } from './token.ts';

export interface LoginInput {
  login: string;
  password: string;
  client: Client;
  /** Код второго шага, если он подключён. */
  code?: string;
}

export interface SessionOut {
  token: string;
  expiresAt: string;
  mustChangePassword: boolean;
  mustSetUpSecondFactor: boolean;
}

const wrong = () => new HttpError(401, 'invalid_credentials', 'Неверный логин или пароль');
const codeRequired = () => new HttpError(401, 'second_factor_required', 'Введите код из приложения-аутентификатора');
const wrongCode = () => new HttpError(401, 'invalid_code', 'Код не подходит');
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
  const out = await withOrg(pool, c.org_id, async (db) => {
    const entry = { orgId: c.org_id, actorId: c.person_id, objectType: 'person', objectId: c.person_id };
    const check: CodeCheck | null = ok ? await checkAtLogin(db, c.person_id, input.code) : null;
    if (check === 'missing') return codeRequired();
    if (!ok || check === 'wrong') {
      await insertLoginEvent(db, { ...attempt, result: ok ? 'wrong_code' : 'wrong_password' });
      await creds.registerFailure(db, c.person_id);
      await record(db, { ...entry, action: 'auth.login_failed', details: ok ? { reason: 'wrong_code' } : {} });
      return ok ? wrongCode() : wrong();
    }
    await insertLoginEvent(db, { ...attempt, result: 'success' });
    await creds.registerSuccess(db, c.person_id);
    return openSession(db, c, input.client, ip, entry);
  });
  if (out instanceof HttpError) throw out;
  return out;
}

async function openSession(
  db: PoolClient, c: creds.CredentialRow, client: Client, ip: string | null,
  entry: { orgId: string; actorId: string; objectType: string; objectId: string },
): Promise<SessionOut> {
  const { token, hash } = newToken();
  const until = expiresAt(client);
  await insertSession(db, { orgId: c.org_id, personId: c.person_id, hash, client, expiresAt: until });
  await setCreatedIp(db, hash, ip);
  await record(db, { ...entry, action: 'auth.login', details: { client } });
  const { rows } = await db.query<{ roles: string[] }>(`select roles from core.people where id = $1`, [c.person_id]);
  const setUp = await mustSetUp(db, c.person_id, rows[0]?.roles ?? []);
  return { token, expiresAt: until, mustChangePassword: c.must_change, mustSetUpSecondFactor: setUp };
}
