import type { PoolClient } from 'pg';
import { conflict, HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import * as creds from '../repo/credentials.ts';
import { revokeAllSessions, revokeSession } from '../repo/sessions.ts';
import { hashPassword, verifyPassword } from './password.ts';

interface Actor {
  orgId: string;
  userId: string;
  sessionId: string | null;
}

export async function logout(db: PoolClient, me: Actor): Promise<void> {
  if (me.sessionId) await revokeSession(db, me.sessionId);
}

/** Смена своего пароля: нужен текущий; все другие входы закрываются, текущий остаётся. */
export async function changePassword(db: PoolClient, me: Actor, current: string, next: string): Promise<void> {
  const stored = await creds.passwordHashOf(db, me.userId);
  if (!stored || !(await verifyPassword(current, stored))) {
    throw new HttpError(400, 'wrong_password', 'Текущий пароль указан неверно');
  }
  if (current === next) throw new HttpError(400, 'same_password', 'Новый пароль совпадает с текущим');
  await creds.setPassword(db, me.userId, await hashPassword(next), false);
  await revokeAllSessions(db, me.userId, me.sessionId);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.password_changed', objectType: 'person', objectId: me.userId, details: {} });
}

/** Выдать логин и временный пароль (или сбросить забытый). Права на сотрудника проверяет модуль people. */
export async function setCredentials(db: PoolClient, me: Actor, personId: string, login: string, temp: string) {
  try {
    await creds.upsertCredentials(db, me.orgId, personId, login, await hashPassword(temp));
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw conflict('Такой логин уже занят');
    throw err;
  }
  await revokeAllSessions(db, personId);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.credentials_set', objectType: 'person', objectId: personId, details: {} });
}

export const revokeAllFor = (db: PoolClient, personId: string) => revokeAllSessions(db, personId);
export const peopleWithLogin = creds.peopleWithLogin;
export const loginStates = creds.loginStates;
/** Снять блокировку входа после неверных паролей: счёт ошибок с нуля, пароль прежний. */
export const unlockLogin = creds.registerSuccess;

/** Кто владеет логином (до входа, через функцию базы): номер сотрудника и организации или null. */
export async function personByLogin(db: PoolClient, login: string): Promise<{ personId: string; orgId: string } | null> {
  const row = await creds.credentialForLogin(db, login);
  return row ? { personId: row.person_id, orgId: row.org_id } : null;
}
