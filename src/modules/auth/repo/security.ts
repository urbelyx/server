import type { Queryable } from '../../../db/pool.ts';

export type LoginResult = 'success' | 'wrong_password' | 'wrong_code' | 'locked';

export async function insertLoginEvent(
  db: Queryable, e: { orgId: string; personId: string; result: LoginResult; client: string; ip: string | null },
): Promise<void> {
  await db.query(
    `insert into auth.login_events (org_id, person_id, result, client, ip) values ($1, $2, $3, $4, $5)`,
    [e.orgId, e.personId, e.result, e.client, e.ip],
  );
}

export async function loginEvents(db: Queryable, personId: string, limit: number) {
  const { rows } = await db.query(
    `select at, result, client, host(ip) as ip from auth.login_events
     where person_id = $1 and at > now() - interval '30 days' order by at desc limit $2`,
    [personId, limit],
  );
  return rows;
}

export interface SessionInfoRow {
  id: string;
  client: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string | null;
  ip: string | null;
}

export async function liveSessionsOf(db: Queryable, personId: string): Promise<SessionInfoRow[]> {
  const { rows } = await db.query<SessionInfoRow>(
    `select id, client, created_at as "createdAt", expires_at as "expiresAt", last_seen_at as "lastSeenAt",
       host(coalesce(last_ip, created_ip)) as ip
     from auth.sessions where person_id = $1 and revoked_at is null and expires_at > now()
     order by coalesce(last_seen_at, created_at) desc`,
    [personId],
  );
  return rows;
}

/** Закрыть один вход человека. false — такого действующего входа у него нет. */
export async function revokeOwned(db: Queryable, personId: string, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update auth.sessions set revoked_at = now() where id = $1 and person_id = $2 and revoked_at is null and expires_at > now()`,
    [id, personId],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * Отметить запрос входа: не чаще раза в 5 минут, чтобы не писать в базу на каждый запрос.
 * Вход приложения при этом продлевается на 30 дней от сейчас: кто пользуется приложением, тот не выходит.
 */
export async function touchSession(db: Queryable, id: string, ip: string | null): Promise<void> {
  await db.query(
    `update auth.sessions set last_seen_at = now(), last_ip = coalesce($2::inet, last_ip),
       expires_at = case when client = 'android' then greatest(expires_at, now() + interval '30 days') else expires_at end
     where id = $1 and (last_seen_at is null or last_seen_at < now() - interval '5 minutes')`,
    [id, ip],
  );
}

export async function setCreatedIp(db: Queryable, tokenHash: Buffer, ip: string | null): Promise<void> {
  if (ip) await db.query(`update auth.sessions set created_ip = $2 where token_hash = $1`, [tokenHash, ip]);
}

/** Адреса старше 30 дней стираются: и в попытках входа, и у входов. */
export async function forgetOldAddresses(db: Queryable): Promise<void> {
  await db.query(`delete from auth.login_events where at < now() - interval '30 days'`);
  await db.query(
    `update auth.sessions set created_ip = null, last_ip = null
     where (created_ip is not null or last_ip is not null) and coalesce(last_seen_at, created_at) < now() - interval '30 days'`,
  );
}
