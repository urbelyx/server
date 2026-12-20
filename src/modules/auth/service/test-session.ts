import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { record } from '../../journal/index.ts';
import * as creds from '../repo/credentials.ts';
import { insertSession } from '../repo/sessions.ts';
import { hashPassword } from './password.ts';
import { newToken, type Client } from './token.ts';

/** Только проверочные учётки и только на короткий срок. */
export const TEST_LOGIN = /^test\.[a-z0-9._-]{1,95}$/;
export const TEST_MAX_HOURS = 12;

/**
 * Ключ входа проверочной учётке без пароля — для живых проверок приложения и панели с сервера.
 * Если пароль временный (обязательная смена), он заменяется случайным, который никто не знает: иначе
 * проверочный вход упрётся в «смените пароль», а показанный когда-то временный пароль не станет постоянным.
 * Нужен снова вход по паролю — `people reset`.
 */
export async function issueTestSession(
  pool: pg.Pool,
  input: { login: string; client: Client; hours: number },
): Promise<{ token: string; expiresAt: string; personId: string; passwordReplaced: boolean }> {
  if (!TEST_LOGIN.test(input.login)) throw new Error('Только для проверочных учёток с логином test.*');
  if (!(input.hours > 0 && input.hours <= TEST_MAX_HOURS)) throw new Error(`Срок от 1 до ${TEST_MAX_HOURS} часов`);
  const c = await creds.credentialForLogin(pool, input.login);
  if (!c || !c.active) throw new Error('Учётка не найдена или неактивна');
  return withOrg(pool, c.org_id, async (db) => {
    const passwordReplaced = c.must_change;
    if (passwordReplaced) await creds.setPassword(db, c.person_id, await hashPassword(randomBytes(24).toString('base64url')), false);
    const { token, hash } = newToken();
    const expiresAt = new Date(Date.now() + input.hours * 3600_000).toISOString();
    await insertSession(db, { orgId: c.org_id, personId: c.person_id, hash, client: input.client, expiresAt });
    await record(db, {
      orgId: c.org_id, actorId: null, action: 'auth.test_session_issued', objectType: 'person', objectId: c.person_id,
      details: { client: input.client, hours: input.hours, passwordReplaced },
  });
  return { token, expiresAt, personId: c.person_id, passwordReplaced };
  });
}
