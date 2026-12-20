// Вход работника по коду от мастера: 8 цифр, 10 минут, один раз; новый код отменяет прежний.
// Перенесено из старой системы (worker-login-codes). В базе только отпечаток кода.
import { createHash, randomInt } from 'node:crypto';
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { insertLoginEvent } from '../repo/security.ts';
import { deviceAtLogin } from './devices.ts';
import { openSession, type SessionOut } from './login.ts';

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
export async function loginByCode(
  pool: pg.Pool, input: { code: string; deviceId?: string; deviceName?: string }, ip: string | null,
): Promise<SessionOut> {
  const code = normalizeCode(input.code);
  if (!code) throw invalid();
  const { rows } = await pool.query<{ org_id: string; person_id: string }>(`select * from auth.take_login_code($1)`, [hashCode(code)]);
  const who = rows[0] ? { orgId: rows[0].org_id, personId: rows[0].person_id } : null;
  if (!who) throw invalid();
  return withOrg(pool, who.orgId, async (db) => {
    const issuer = await db.query<{ by: string | null; roles: string[] }>(
      `select c.created_by as by, p.roles from auth.login_codes c join core.people p on p.id = c.person_id
       where c.code_hash = $1`, [hashCode(code)]);
    const meta = issuer.rows[0];
    // Код выдал мастер лично — телефон сразу доверенный.
    const dev = await deviceAtLogin(db, { ...who, roles: meta?.roles ?? [] }, { id: input.deviceId, name: input.deviceName }, meta?.by ?? who.personId);
    await insertLoginEvent(db, { ...who, result: 'success', client: 'android', ip });
    const session = await openSession(db, who, 'android', ip, { deviceId: dev.deviceId, by: 'code' });
    return { ...session, mustChangePassword: false, mustSetUpSecondFactor: false, deviceApproval: dev.approval };
  });
}
