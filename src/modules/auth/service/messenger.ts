// Вход сотрудника через MAX и привязка MAX (как в старом приложении). Включается галочкой организации messengerLogin.
// Приложение получает ссылку на бота с кодом; бот по привязанному MAX подтверждает вход; приложение забирает ключ.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type pg from 'pg';
import type { PoolClient } from 'pg';
import { withOrg } from '../../../db/pool.ts';
import { HttpError } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/messenger.ts';
import { insertLoginEvent } from '../repo/security.ts';
import { deviceAtLogin } from './devices.ts';
import { openSession, type SessionOut } from './login.ts';

export const LOGIN_TTL_MS = 5 * 60 * 1000;
export const LINK_TTL_MS = 10 * 60 * 1000;
type Channel = 'max';

export const codeHash = (kind: 'login' | 'link', code: string) =>
  createHash('sha256').update(`urbelyx-messenger-${kind}:${code}`).digest();
const requestHash = (token: string) => createHash('sha256').update(`urbelyx-messenger-request:${token}`).digest();
const newCode = () => String(randomInt(0, 10 ** 8)).padStart(8, '0');

/** Адрес бота MAX из окружения (MAX_BOT_URL, только https). Нет — вход через MAX на сервере не настроен. */
export function botUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const url = env.MAX_BOT_URL?.trim();
  return url && /^https:\/\/[^\s?#]+$/.test(url) ? url : null;
}
const linkTo = (url: string, start: string) => `${url}?start=${start}`;
const notConfigured = () => new HttpError(404, 'not_found', 'Вход через MAX на сервере не настроен');

export function channels() {
  const url = botUrl();
  return { items: url ? [{ channel: 'max' as const, title: 'MAX', botUrl: url }] : [] };
}

export async function startLogin(pool: pg.Pool, input: { channel: Channel; deviceId?: string; deviceName?: string }) {
  const url = botUrl();
  if (!url) throw notConfigured();
  const requestToken = randomBytes(32).toString('base64url');
  const code = newCode();
  const matchCode = String(randomInt(10, 100));
  const expiresAt = new Date(Date.now() + LOGIN_TTL_MS).toISOString();
  await repo.startLogin(pool, { request: requestHash(requestToken), code: codeHash('login', code), channel: input.channel,
    deviceId: input.deviceId, deviceName: input.deviceName, until: expiresAt, match: matchCode });
  const start = `login_${code}`;
  return { requestToken, start, link: linkTo(url, start), matchCode, expiresAt };
}

const DENIED: Record<string, string> = {
  messenger_login_disabled: 'Вход через MAX в вашей организации выключен. Войдите по логину и паролю',
  messenger_not_linked: 'Этот MAX не привязан к сотруднику. Войдите по логину и паролю и привяжите MAX в профиле',
  messenger_wrong_match: 'В MAX выбрали другое число. Вход отменён — начните заново',
};

export async function pollLogin(pool: pg.Pool, requestToken: string, ip: string | null): Promise<SessionOut | { state: 'pending' }> {
  const r = await repo.pollLogin(pool, requestHash(requestToken));
  if (r.state === 'pending') return { state: 'pending' };
  if (r.state === 'expired') throw new HttpError(401, 'invalid_code', 'Ссылка устарела. Начните вход заново');
  if (r.state === 'denied' || !r.org_id || !r.person_id) {
    const code = r.reason && DENIED[r.reason] ? r.reason : 'messenger_not_linked';
    throw new HttpError(403, code, DENIED[code]!);
  }
  const who = { orgId: r.org_id, personId: r.person_id };
  return withOrg(pool, who.orgId, async (db) => {
    const roles = (await db.query<{ roles: string[] }>(`select roles from core.people where id = $1`, [who.personId])).rows[0]?.roles ?? [];
    const dev = await deviceAtLogin(db, { ...who, roles }, { id: r.device_id ?? undefined, name: r.device_name ?? undefined });
    await insertLoginEvent(db, { ...who, result: 'success', client: 'android', ip });
    const session = await openSession(db, who, 'android', ip, { deviceId: dev.deviceId, by: 'messenger' });
    return { ...session, mustChangePassword: false, mustSetUpSecondFactor: false, deviceApproval: dev.approval };
  });
}

export async function issueLink(db: PoolClient, me: Principal) {
  const url = botUrl();
  if (!url) throw notConfigured();
  const code = newCode();
  const expiresAt = new Date(Date.now() + LINK_TTL_MS).toISOString();
  await repo.insertLinkCode(db, { orgId: me.orgId, personId: me.userId, channel: 'max', hash: codeHash('link', code), until: expiresAt });
  const start = `link_${code}`;
  return { start, link: linkTo(url, start), expiresAt };
}

export const personLinks = async (db: PoolClient, personId: string) => ({ items: await repo.linksOf(db, personId) });

export const myLinks = async (db: PoolClient, personId: string) => ({ items: await repo.linksOf(db, personId) });

/** Отвязать MAX (сам или тот, у кого people.manage — право проверяет вызывающий). */
export async function unlink(db: PoolClient, me: Principal, personId: string, channel: Channel): Promise<void> {
  if (!(await repo.removeLink(db, personId, channel))) return;
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'people.messenger_unlinked', objectType: 'person', objectId: personId, details: { channel } });
}

