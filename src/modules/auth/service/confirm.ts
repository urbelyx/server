// Панель ждёт подтверждения входа: 202 — ждём, 200 — ключ (один раз), 401 — отказ, истекло или неверный код.
import type pg from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import * as creds from '../repo/credentials.ts';
import * as challenges from '../repo/challenges.ts';
import { insertLoginEvent } from '../repo/security.ts';
import { failCode, openSession, type SessionOut } from './login.ts';
import { challengeHash, verifyAnyCode } from './second-step.ts';

const expired = () => new HttpError(401, 'challenge_expired', 'Время вышло. Войдите заново');
const denied = () => new HttpError(401, 'login_denied', 'Вход отклонён на телефоне');

export async function confirmLogin(
  pool: pg.Pool, input: { challenge: string; code?: string }, ip: string | null,
): Promise<SessionOut | { state: 'pending' }> {
  const ref = await challenges.challengeFor(pool, challengeHash(input.challenge));
  if (!ref) throw expired();
  const who = { orgId: ref.org_id, personId: ref.person_id };
  const out = await withOrg(pool, ref.org_id, async (db): Promise<SessionOut | { state: 'pending' } | HttpError> => {
    const c = await challenges.challengeById(db, ref.id);
    if (!c || c.state === 'used') return expired();
    if (c.state === 'denied') return denied();
    if (c.expired && c.state === 'pending') return expired();
    if (c.state === 'pending' && !input.code) return { state: 'pending' };
    if (c.state === 'pending') {
      const cred = await db.query<{ locked: boolean }>(
        `select coalesce(locked_until > now(), false) as locked from auth.credentials where person_id = $1`, [who.personId]);
      if (cred.rows[0]?.locked) return new HttpError(429, 'locked', 'Вход временно закрыт после неверных попыток. Попробуйте через 15 минут');
      if (!(await verifyAnyCode(db, who.personId, input.code!))) return failCode(db, who, 'web', ip);
    }
    if (!(await challenges.move(db, c.id, c.state, 'used'))) return expired();
    await insertLoginEvent(db, { ...who, result: 'success', client: 'web', ip });
    await creds.registerSuccess(db, who.personId);
    const { rows } = await db.query<{ must_change: boolean }>(`select must_change from auth.credentials where person_id = $1`, [who.personId]);
    const session = await openSession(db, who, 'web', ip, { verified: true });
    return { ...session, mustChangePassword: rows[0]?.must_change ?? false, mustSetUpSecondFactor: false };
  });
  if (out instanceof HttpError) throw out;
  return out;
}
