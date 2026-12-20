import type { Queryable } from '../../../db/pool.ts';

export interface ChallengeRow {
  id: string;
  personId: string;
  number: string;
  choices: string[];
  where: string;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
  state: 'pending' | 'approved' | 'denied' | 'used';
  expired: boolean;
}

const COLS = `id, person_id as "personId", number, choices, where_text as "where", host(ip) as ip,
  created_at as "createdAt", expires_at as "expiresAt", state, expires_at <= now() as expired`;

export async function challengeFor(db: Queryable, hash: Buffer): Promise<{ id: string; org_id: string; person_id: string } | null> {
  const { rows } = await db.query<{ id: string; org_id: string; person_id: string }>(`select * from auth.challenge_for($1)`, [hash]);
  return rows[0] ?? null;
}

export async function pendingCount(db: Queryable, personId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from auth.login_challenges where person_id = $1 and state = 'pending' and expires_at > now()`, [personId]);
  return rows[0]!.n;
}

export async function insertChallenge(
  db: Queryable, c: { orgId: string; personId: string; hash: Buffer; number: string; choices: string[]; where: string; ip: string | null; expiresAt: string },
): Promise<string> {
  await db.query(`delete from auth.login_challenges where created_at < now() - interval '1 day'`);
  const { rows } = await db.query<{ id: string }>(
    `insert into auth.login_challenges (org_id, person_id, challenge_hash, number, choices, where_text, ip, expires_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [c.orgId, c.personId, c.hash, c.number, c.choices, c.where, c.ip, c.expiresAt],
  );
  return rows[0]!.id;
}

export async function challengeById(db: Queryable, id: string): Promise<ChallengeRow | null> {
  const { rows } = await db.query<ChallengeRow>(`select ${COLS} from auth.login_challenges where id = $1`, [id]);
  return rows[0] ?? null;
}

export async function pendingOf(db: Queryable, personId: string): Promise<ChallengeRow[]> {
  const { rows } = await db.query<ChallengeRow>(
    `select ${COLS} from auth.login_challenges where person_id = $1 and state = 'pending' and expires_at > now() order by created_at desc`,
    [personId]);
  return rows;
}

/** Перевести из одного состояния в другое; false — уже не в нём (ответили раньше или забрали). */
export async function move(db: Queryable, id: string, from: string, to: string, deviceId: string | null = null): Promise<boolean> {
  const { rowCount } = await db.query(
    `update auth.login_challenges set state = $3, decided_at = coalesce(decided_at, now()), decided_device = coalesce(decided_device, $4)
     where id = $1 and state = $2`, [id, from, to, deviceId]);
  return (rowCount ?? 0) > 0;
}
