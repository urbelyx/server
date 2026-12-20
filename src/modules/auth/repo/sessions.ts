import type { Queryable } from '../../../db/pool.ts';

export interface SessionRow {
  session_id: string;
  org_id: string;
  person_id: string;
  must_change: boolean;
}

/** Поиск по ключу до входа (организация ещё неизвестна) — через функцию базы. Только действующие ключи. */
export async function sessionForToken(db: Queryable, hash: Buffer): Promise<SessionRow | null> {
  const { rows } = await db.query<SessionRow>(`select * from auth.session_for_token($1)`, [hash]);
  return rows[0] ?? null;
}

export async function insertSession(
  db: Queryable,
  s: { orgId: string; personId: string; hash: Buffer; client: string; expiresAt: string },
): Promise<void> {
  await db.query(
    `insert into auth.sessions (token_hash, org_id, person_id, client, expires_at) values ($1, $2, $3, $4, $5)`,
    [s.hash, s.orgId, s.personId, s.client, s.expiresAt],
  );
}

export async function revokeSession(db: Queryable, id: string): Promise<void> {
  await db.query(`update auth.sessions set revoked_at = now() where id = $1 and revoked_at is null`, [id]);
}

/** Закрыть все входы человека, кроме одного (текущего), если он указан. */
export async function revokeAllSessions(db: Queryable, personId: string, exceptId: string | null = null): Promise<void> {
  await db.query(
    `update auth.sessions set revoked_at = now()
     where person_id = $1 and revoked_at is null and ($2::uuid is null or id <> $2)`,
    [personId, exceptId],
  );
}

/** Какие из входов ещё действуют (не закрыты и не просрочены). */
export async function liveSessionIds(db: Queryable, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const { rows } = await db.query<{ id: string }>(
    `select id from auth.sessions where id = any($1::uuid[]) and revoked_at is null and expires_at > now()`, [ids]);
  return new Set(rows.map((r) => r.id));
}
