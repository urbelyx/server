// Вход работника по коду от мастера: 8 цифр, 10 минут, один раз; новый код отменяет прежний.
// Перенесено из старой системы (worker-login-codes). В базе только отпечаток кода.
import { createHash, randomInt } from 'node:crypto';
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { insertLoginEvent, setCreatedIp } from '../repo/security.ts';
import { insertSession } from '../repo/sessions.ts';
import type { SessionOut } from './login.ts';
import { expiresAt, newToken } from './token.ts';

export const CODE_TTL_MS = 10 * 60 * 1000;
const DIGITS = 8;
const QR_PREFIX = 'URBELYX-STAFF-LOGIN:';

const hashCode = (code: string) => createHash('sha256').update(`urbelyx-login-code:${code}`).digest();

/** Только цифры: пробелы, дефисы и приставка из QR убираются. Неверная длина — null. */
export function normalizeCode(raw: string): string | null {
  const digits = raw.trim().replace(new RegExp(`^${QR_PREFIX}`, 'i'), '').replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${DIGITS}}$`).test(digits) ? digits : null;
}

interface Actor {
  orgId: string;
  userId: string;
}

/** Выдать код. Кому можно — проверяет модуль people. */
export async function issueCode(db: PoolClient, me: Actor, personId: string) {
  await db.query(`delete from auth.login_codes where created_at < now() - interval '7 days'`);
  await db.query(`update auth.login_codes set revoked_at = now() where person_id = $1 and used_at is null and revoked_at is null`, [personId]);
  const code = String(randomInt(0, 10 ** DIGITS)).padStart(DIGITS, '0');
  const until = new Date(Date.now() + CODE_TTL_MS).toISOString();
  await db.query(
    `insert into auth.login_codes (org_id, person_id, code_hash, created_by, expires_at) values ($1, $2, $3, $4, $5)`,
    [me.orgId, personId, hashCode(code), me.userId, until],
  );
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'auth.login_code_issued', objectType: 'person', objectId: personId, details: {} });
  return { code, expiresAt: until, qr: `${QR_PREFIX}${code}` };
}

const invalid = () => new HttpError(401, 'invalid_code', 'Код не подходит или устарел. Попросите у мастера новый');

/** Войти по коду: код гасится атомарно функцией базы, дальше — обычный вход приложения. */
export async function loginByCode(pool: pg.Pool, raw: string, ip: string | null): Promise<SessionOut> {
  const code = normalizeCode(raw);
  if (!code) throw invalid();
  const { rows } = await pool.query<{ org_id: string; person_id: string }>(`select * from auth.take_login_code($1)`, [hashCode(code)]);
  const who = rows[0];
  if (!who) throw invalid();
  return withOrg(pool, who.org_id, async (db) => {
    const { token, hash } = newToken();
    const until = expiresAt('android');
    await insertSession(db, { orgId: who.org_id, personId: who.person_id, hash, client: 'android', expiresAt: until });
    await setCreatedIp(db, hash, ip);
    await insertLoginEvent(db, { orgId: who.org_id, personId: who.person_id, result: 'success', client: 'android', ip });
    await record(db, { orgId: who.org_id, actorId: who.person_id, action: 'auth.login', details: { client: 'android', by: 'code' }, objectType: 'person', objectId: who.person_id });
    return { token, expiresAt: until, mustChangePassword: false, mustSetUpSecondFactor: false };
  });
}
