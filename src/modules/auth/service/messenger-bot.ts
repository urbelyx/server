// Бот: «Начать» по ссылке входа или привязки (`/start login_12345678`, `/start link_12345678`) и выбор числа при входе.
// Это сотрудник, а не житель: такое сообщение в разбор заявок не попадает.
import { randomInt } from 'node:crypto';
import type { PoolClient } from 'pg';
import { brandName } from '../../../brand.ts';
import { record } from '../../journal/index.ts';
import { getOrgSettings } from '../../settings/index.ts';
import * as repo from '../repo/messenger.ts';
import { codeHash } from './messenger.ts';

const START = /^\/start\s+(login|link)_(\d{8})$/i;
const PICK = /^mlogin:(\d{8}):(\d{2})$/;
const stale = () => `Ссылка устарела. Откройте её заново в приложении «${brandName()}»`;

export interface StaffStart { orgId: string; channel: 'max'; senderId: string; chatId: string; text: string | null | undefined }
export interface StaffReply { text: string; buttons: { text: string; kind: 'action'; action: string }[][] }

const say = (text: string): StaffReply => ({ text, buttons: [] });

/** Ответ бота или null, если это не ссылка и не кнопка сотрудника. */
export async function staffStart(db: PoolClient, s: StaffStart): Promise<StaffReply | null> {
  const raw = (s.text ?? '').trim();
  const pick = PICK.exec(raw);
  if (pick) return picked(db, s, pick[1]!, pick[2]!);
  const m = START.exec(raw);
  if (!m) return null;
  return m[1]!.toLowerCase() === 'link' ? link(db, s, m[2]!) : login(db, s, m[2]!);
}

async function link(db: PoolClient, s: StaffStart, code: string): Promise<StaffReply> {
  const who = await repo.takeLinkCode(db, s.channel, codeHash('link', code));
  if (!who) return say(stale());
  await repo.saveLink(db, s.orgId, who.personId, s.channel, s.senderId, s.chatId);
  await record(db, { orgId: s.orgId, actorId: who.personId, action: 'people.messenger_linked', objectType: 'person', objectId: who.personId, details: { channel: s.channel } });
  const on = (await getOrgSettings(db)).messengerLogin;
  return say(on
    ? `MAX привязан: ${who.name}. Теперь в приложение можно входить кнопкой «Войти через MAX»`
    : `MAX привязан: ${who.name}. Вход через MAX заработает, когда организация его включит`);
}

/** Можно ли этому MAX входить: галочка организации и привязка. Нет — вход отклонён, ответ сотруднику. */
async function gate(db: PoolClient, s: StaffStart, hash: Buffer): Promise<{ id: string; name: string } | StaffReply> {
  const deny = async (reason: string, text: string) =>
    say((await repo.decideLogin(db, { code: hash, channel: s.channel, orgId: s.orgId, personId: null, state: 'denied', reason })) ? text : stale());
  if (!(await getOrgSettings(db)).messengerLogin) {
    return deny('messenger_login_disabled', 'Вход через MAX в вашей организации выключен. Войдите в приложение по логину и паролю');
  }
  const person = await repo.personBySender(db, s.channel, s.senderId);
  return person ?? deny('messenger_not_linked', 'Этот MAX не привязан к сотруднику. Войдите в приложение по логину и паролю и привяжите MAX в профиле');
}

/** Три числа на выбор: верное и два других, в случайном порядке. */
function options(match: string): string[] {
  const set = new Set([match]);
  while (set.size < 3) set.add(String(randomInt(10, 100)));
  return [...set].sort(() => randomInt(0, 3) - 1);
}

async function login(db: PoolClient, s: StaffStart, code: string): Promise<StaffReply> {
  const hash = codeHash('login', code);
  const person = await gate(db, s, hash);
  if ('text' in person) return person;
  const pending = await repo.matchOf(db, hash, s.channel);
  if (!pending?.match) return say(stale());
  const where = pending.deviceName ? ` на телефоне «${pending.deviceName}»` : '';
  return {
    text: `${person.name}, вход в приложение «${brandName()}»${where}. Нажмите число, которое видите на экране телефона. Если вход начинали не вы — ничего не нажимайте`,
    buttons: [options(pending.match).map((n) => ({ text: n, kind: 'action' as const, action: `mlogin:${code}:${n}` }))],
  };
}

async function picked(db: PoolClient, s: StaffStart, code: string, number: string): Promise<StaffReply> {
  const hash = codeHash('login', code);
  const person = await gate(db, s, hash);
  if ('text' in person) return person;
  const pending = await repo.matchOf(db, hash, s.channel);
  if (!pending?.match) return say(stale());
  const decide = (state: 'approved' | 'denied', reason: string | null) =>
    repo.decideLogin(db, { code: hash, channel: s.channel, orgId: s.orgId, personId: state === 'approved' ? person.id : null, state, reason });
  if (number !== pending.match) {
    await decide('denied', 'messenger_wrong_match');
    return say('Число не то. Вход отменён. Если входили вы — начните вход в приложении заново');
  }
  if (!(await decide('approved', null))) return say(stale());
  return say(`Вход подтверждён: ${person.name}. Вернитесь в приложение «${brandName()}». Если входили не вы — сообщите начальнику`);
}
