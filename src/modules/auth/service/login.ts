import type pg from 'pg';
import type { PoolClient } from 'pg';
import { brandName } from '../../../brand.ts';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as creds from '../repo/credentials.ts';
import { setSessionDevice } from '../repo/devices.ts';
import { insertLoginEvent, setCreatedIp } from '../repo/security.ts';
import { insertSession } from '../repo/sessions.ts';
import { deviceAtLogin, type DeviceApproval } from './devices.ts';
import { burnTime, verifyPassword } from './password.ts';
import { requiredFor } from './second-factor.ts';
import { confirmMethods, startChallenge, verifyAnyCode } from './second-step.ts';
import { secondFactorOf } from '../repo/second-factor.ts';
import { expiresAt, newToken, type Client } from './token.ts';

export interface LoginInput {
  login: string;
  password: string;
  client: Client;
  /** Код второго шага (панель): из нашего приложения или приложения-аутентификатора. */
  code?: string;
  deviceId?: string;
  deviceName?: string;
}

export interface LoginMeta {
  ip: string | null;
  userAgent?: string;
}

export interface SessionOut {
  token: string;
  expiresAt: string;
  mustChangePassword: boolean;
  mustSetUpSecondFactor: false;
  deviceApproval?: DeviceApproval;
}

export interface ChallengeOut {
  challenge: string;
  expiresAt: string;
  number: string;
  methods: readonly ('app' | 'code')[];
}

const wrong = () => new HttpError(401, 'invalid_credentials', 'Неверный логин или пароль');
export const wrongCode = () => new HttpError(401, 'invalid_code', 'Код не подходит');
const locked = () => new HttpError(429, 'locked', 'Вход временно закрыт после неверных попыток. Попробуйте через 15 минут');
const noDevice = (pending: boolean) => pending
  ? new HttpError(403, 'device_pending', 'Ваш телефон ждёт подтверждения: его даёт начальник или кадровик. После подтверждения войдите снова')
  : new HttpError(403, 'trusted_device_required', `Сначала войдите в приложение «${brandName()}» на телефоне — его подтвердит начальник или кадровик`);

type Who = { orgId: string; personId: string };

/** Ключ входа; для панели verified — прошёл второй шаг. */
export async function openSession(
  db: PoolClient, who: Who, client: Client, ip: string | null, s: { deviceId?: string | null; verified?: boolean; by?: string } = {},
): Promise<{ token: string; expiresAt: string }> {
  const { token, hash } = newToken();
  const until = expiresAt(client);
  await insertSession(db, { orgId: who.orgId, personId: who.personId, hash, client, expiresAt: until });
  await setCreatedIp(db, hash, ip);
  await setSessionDevice(db, hash, s.deviceId ?? null, s.verified ?? false);
  await record(db, { orgId: who.orgId, actorId: who.personId, action: 'auth.login', objectType: 'person', objectId: who.personId, details: { client, ...(s.by ? { by: s.by } : {}) } });
  return { token, expiresAt: until };
}

/** Неверный код второго шага: считается как неверный пароль. */
export async function failCode(db: PoolClient, who: Who, client: string, ip: string | null): Promise<HttpError> {
  await insertLoginEvent(db, { ...who, result: 'wrong_code', client, ip });
  await creds.registerFailure(db, who.personId);
  await record(db, { orgId: who.orgId, actorId: who.personId, action: 'auth.login_failed', objectType: 'person', objectId: who.personId, details: { reason: 'wrong_code' } });
  return wrongCode();
}

/**
 * Вход: неизвестный логин, неверный пароль и неактивный сотрудник дают одинаковый ответ.
 * Попытка по известному логину пишется в журнал попыток с адресом (хранится 30 дней).
 * Второй шаг: приложение — доверенный телефон; панель — подтверждение на телефоне (202) или код.
 */
export async function login(pool: pg.Pool, input: LoginInput, meta: LoginMeta = { ip: null }): Promise<SessionOut | ChallengeOut> {
  const c = await creds.credentialForLogin(pool, input.login.trim().toLowerCase());
  if (!c) {
    await burnTime(input.password);
    throw wrong();
  }
  const who = { orgId: c.org_id, personId: c.person_id };
  const attempt = { ...who, client: input.client, ip: meta.ip };
  if (c.locked_until && c.locked_until > new Date()) {
    await withOrg(pool, c.org_id, (db) => insertLoginEvent(db, { ...attempt, result: 'locked' }));
    throw locked();
  }
  const ok = (await verifyPassword(input.password, c.password_hash)) && c.active;
  const out = await withOrg(pool, c.org_id, async (db): Promise<SessionOut | ChallengeOut | HttpError> => {
    if (!ok) {
      await insertLoginEvent(db, { ...attempt, result: 'wrong_password' });
      await creds.registerFailure(db, c.person_id);
      await record(db, { orgId: who.orgId, actorId: who.personId, action: 'auth.login_failed', objectType: 'person', objectId: who.personId, details: {} });
      return wrong();
    }
    const { rows } = await db.query<{ roles: string[] }>(`select roles from core.people where id = $1`, [c.person_id]);
    const roles = rows[0]?.roles ?? [];
    const base = { mustChangePassword: c.must_change, mustSetUpSecondFactor: false as const };
    if (input.client === 'android') {
      const dev = await deviceAtLogin(db, { ...who, roles }, { id: input.deviceId, name: input.deviceName });
      await succeed(db, attempt);
      return { ...(await openSession(db, who, 'android', meta.ip, { deviceId: dev.deviceId })), ...base, deviceApproval: dev.approval };
    }
    const own = await secondFactorOf(db, c.person_id);
    if (!(await requiredFor(db, roles)) && !own?.enabledAt) {
      await succeed(db, attempt);
      return { ...(await openSession(db, who, 'web', meta.ip)), ...base };
    }
    if (input.code) {
      if (!(await verifyAnyCode(db, c.person_id, input.code))) return failCode(db, who, 'web', meta.ip);
      await succeed(db, attempt);
      return { ...(await openSession(db, who, 'web', meta.ip, { verified: true })), ...base };
    }
    const m = await confirmMethods(db, c.person_id);
    if (!m.app && !m.code) return noDevice(m.pendingDevice);
    return startChallenge(db, who, meta);
  });
  if (out instanceof HttpError) throw out;
  return out;
}

async function succeed(db: PoolClient, attempt: Who & { client: string; ip: string | null }): Promise<void> {
  await insertLoginEvent(db, { ...attempt, result: 'success' });
  await creds.registerSuccess(db, attempt.personId);
}
