// Бот: «Начать» по ссылке входа или привязки (`/start login_12345678`, `/start link_12345678`).
// Это сотрудник, а не житель: такое сообщение в разбор заявок не попадает.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import * as repo from '../repo/messenger.ts';
import { codeHash } from './messenger.ts';

const START = /^\/start\s+(login|link)_(\d{8})$/i;
const STALE = 'Ссылка устарела. Откройте её заново в приложении Urbelyx';

export interface StaffStart { orgId: string; channel: 'max'; senderId: string; text: string | null | undefined }

/** Ответ бота или null, если это не ссылка сотрудника. */
export async function staffStart(db: PoolClient, s: StaffStart): Promise<string | null> {
  const m = START.exec((s.text ?? '').trim());
  if (!m) return null;
  return m[1]!.toLowerCase() === 'link' ? link(db, s, m[2]!) : login(db, s, m[2]!);
}

async function link(db: PoolClient, s: StaffStart, code: string): Promise<string> {
  const who = await repo.takeLinkCode(db, s.channel, codeHash('link', code));
  if (!who) return STALE;
  await repo.saveLink(db, s.orgId, who.personId, s.channel, s.senderId);
  await record(db, { orgId: s.orgId, actorId: who.personId, action: 'people.messenger_linked', objectType: 'person', objectId: who.personId, details: { channel: s.channel } });
  const on = (await getOrgSettings(db)).messengerLogin;
  return on
    ? `MAX привязан: ${who.name}. Теперь в приложение можно входить кнопкой «Войти через MAX»`
    : `MAX привязан: ${who.name}. Вход через MAX заработает, когда организация его включит`;
}

async function login(db: PoolClient, s: StaffStart, code: string): Promise<string> {
  const hash = codeHash('login', code);
  const decide = (personId: string | null, state: 'approved' | 'denied', reason: string | null) =>
    repo.decideLogin(db, { code: hash, channel: s.channel, orgId: s.orgId, personId, state, reason });
  if (!(await getOrgSettings(db)).messengerLogin) {
    return (await decide(null, 'denied', 'messenger_login_disabled'))
      ? 'Вход через MAX в вашей организации выключен. Войдите в приложение по логину и паролю' : STALE;
  }
  const person = await repo.personBySender(db, s.channel, s.senderId);
  if (!person) {
    return (await decide(null, 'denied', 'messenger_not_linked'))
      ? 'Этот MAX не привязан к сотруднику. Войдите в приложение по логину и паролю и привяжите MAX в профиле' : STALE;
  }
  const done = await decide(person.id, 'approved', null);
  if (!done) return STALE;
  const where = done.deviceName ? ` (${done.deviceName})` : '';
  return `Вход подтверждён: ${person.name}${where}. Вернитесь в приложение Urbelyx. Если входили не вы — сообщите начальнику`;
}
