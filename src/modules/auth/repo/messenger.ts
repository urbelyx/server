// MAX сотрудника, ссылки привязки и вход через MAX (функции базы — до входа организация неизвестна).
import type { Queryable } from '../../../db/pool.ts';

export interface LinkRow { channel: 'max'; linkedAt: string; lastTestAt: string | null }

export async function linksOf(db: Queryable, personId: string): Promise<LinkRow[]> {
  const { rows } = await db.query<LinkRow>(
    `select channel, linked_at as "linkedAt", last_test_at as "lastTestAt" from core.staff_messengers where person_id = $1 order by channel`,
    [personId]);
  return rows.map((r) => ({ ...r, linkedAt: new Date(r.linkedAt).toISOString(), lastTestAt: r.lastTestAt ? new Date(r.lastTestAt).toISOString() : null }));
}

export async function removeLink(db: Queryable, personId: string, channel: string): Promise<boolean> {
  const r = await db.query(`delete from core.staff_messengers where person_id = $1 and channel = $2`, [personId, channel]);
  return (r.rowCount ?? 0) > 0;
}

/** Сотрудник по MAX (только активный). */
export async function personBySender(db: Queryable, channel: string, senderId: string) {
  const { rows } = await db.query<{ id: string; name: string }>(
    `select p.id, p.name from core.staff_messengers m join core.people p on p.id = m.person_id
     where m.channel = $1 and m.sender_id = $2 and p.active`, [channel, senderId]);
  return rows[0] ?? null;
}

export async function insertLinkCode(db: Queryable, l: { orgId: string; personId: string; channel: string; hash: Buffer; until: string }) {
  await db.query(`update core.messenger_link_codes set used_at = now() where person_id = $1 and channel = $2 and used_at is null`,
    [l.personId, l.channel]);
  await db.query(
    `insert into core.messenger_link_codes (org_id, person_id, channel, code_hash, expires_at) values ($1, $2, $3, $4, $5)`,
    [l.orgId, l.personId, l.channel, l.hash, l.until]);
}

/** Погасить ссылку привязки: сотрудник, если ссылка действует и сотрудник активен. */
export async function takeLinkCode(db: Queryable, channel: string, hash: Buffer) {
  const { rows } = await db.query<{ personId: string; name: string }>(
    `update core.messenger_link_codes c set used_at = now() from core.people p
     where c.code_hash = $1 and c.channel = $2 and c.used_at is null and c.expires_at > now() and p.id = c.person_id and p.active
     returning c.person_id as "personId", p.name`, [hash, channel]);
  return rows[0] ?? null;
}

/** Привязать MAX: прежняя привязка этого MAX к другому сотруднику снимается. */
export async function saveLink(db: Queryable, orgId: string, personId: string, channel: string, senderId: string, chatId: string) {
  await db.query(`delete from core.staff_messengers where channel = $1 and sender_id = $2 and person_id <> $3`, [channel, senderId, personId]);
  await db.query(
    `insert into core.staff_messengers (org_id, person_id, channel, sender_id, chat_id) values ($1, $2, $3, $4, $5)
     on conflict (org_id, person_id, channel) do update set sender_id = excluded.sender_id, chat_id = excluded.chat_id, linked_at = now()`,
    [orgId, personId, channel, senderId, chatId]);
}

export async function startLogin(
  db: Queryable, l: { request: Buffer; code: Buffer; channel: string; deviceId?: string; deviceName?: string; until: string; match: string },
) {
  await db.query(`select auth.start_messenger_login_match($1, $2, $3, $4, $5, $6, $7)`,
    [l.request, l.code, l.channel, l.deviceId ?? null, l.deviceName?.slice(0, 100) ?? null, l.until, l.match]);
}

/** Число и устройство ожидающего входа; null — ссылка устарела или уже решена. */
export async function matchOf(db: Queryable, code: Buffer, channel: string): Promise<{ match: string | null; deviceName: string } | null> {
  const { rows } = await db.query<{ match_code: string | null; device_name: string }>(
    `select * from auth.messenger_login_match($1, $2)`, [code, channel]);
  return rows[0] ? { match: rows[0].match_code, deviceName: rows[0].device_name } : null;
}

/** MAX сотрудника: чат для проверочного сообщения. */
export async function staffChat(db: Queryable, personId: string, channel: string): Promise<string | null> {
  const { rows } = await db.query<{ chat_id: string | null }>(
    `select chat_id from core.staff_messengers where person_id = $1 and channel = $2`, [personId, channel]);
  return rows[0] ? (rows[0].chat_id ?? '') : null;
}

export async function markTested(db: Queryable, personId: string, channel: string) {
  await db.query(`update core.staff_messengers set last_test_at = now() where person_id = $1 and channel = $2`, [personId, channel]);
}

/** Решение бота. null — ссылка устарела или уже решена. */
export async function decideLogin(
  db: Queryable, d: { code: Buffer; channel: string; orgId: string; personId: string | null; state: 'approved' | 'denied'; reason: string | null },
): Promise<{ deviceName: string } | null> {
  const { rows } = await db.query<{ device_name: string }>(`select * from auth.decide_messenger_login($1, $2, $3, $4, $5, $6)`,
    [d.code, d.channel, d.orgId, d.personId, d.state, d.reason]);
  return rows[0] ? { deviceName: rows[0].device_name } : null;
}

export interface PollRow {
  state: 'pending' | 'approved' | 'denied' | 'expired';
  reason: string | null;
  org_id: string | null;
  person_id: string | null;
  device_id: string | null;
  device_name: string | null;
}

export async function pollLogin(db: Queryable, request: Buffer): Promise<PollRow> {
  const { rows } = await db.query<PollRow>(`select * from auth.poll_messenger_login($1)`, [request]);
  return rows[0]!;
}
