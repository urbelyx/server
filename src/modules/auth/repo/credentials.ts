import type { Queryable } from '../../../db/pool.ts';

export interface CredentialRow {
  person_id: string;
  org_id: string;
  password_hash: string;
  must_change: boolean;
  failed_count: number;
  locked_until: Date | null;
  active: boolean;
}

/** Поиск по логину до входа (организация ещё неизвестна) — через функцию базы. */
export async function credentialForLogin(db: Queryable, login: string): Promise<CredentialRow | null> {
  const { rows } = await db.query<CredentialRow>(`select * from auth.credential_for_login($1)`, [login]);
  return rows[0] ?? null;
}

export async function passwordHashOf(db: Queryable, personId: string): Promise<string | null> {
  const { rows } = await db.query<{ password_hash: string }>(
    `select password_hash from auth.credentials where person_id = $1`,
    [personId],
  );
  return rows[0]?.password_hash ?? null;
}

/** Неверный пароль: счётчик растёт; на пятой ошибке вход закрывается на 15 минут, счётчик обнуляется. */
export async function registerFailure(db: Queryable, personId: string): Promise<void> {
  await db.query(
    `update auth.credentials set
       locked_until = case when failed_count + 1 >= 5 then now() + interval '15 minutes' else locked_until end,
       failed_count = case when failed_count + 1 >= 5 then 0 else failed_count + 1 end
     where person_id = $1`,
    [personId],
  );
}

export async function registerSuccess(db: Queryable, personId: string): Promise<void> {
  await db.query(`update auth.credentials set failed_count = 0, locked_until = null where person_id = $1`, [personId]);
}

export async function setPassword(db: Queryable, personId: string, hash: string, mustChange: boolean): Promise<void> {
  await db.query(
    `update auth.credentials set password_hash = $2, must_change = $3, failed_count = 0, locked_until = null,
       changed_at = now() where person_id = $1`,
    [personId, hash, mustChange],
  );
}

export async function upsertCredentials(db: Queryable, orgId: string, personId: string, login: string, hash: string) {
  await db.query(
    `insert into auth.credentials (person_id, org_id, login, password_hash, must_change) values ($1, $2, $3, $4, true)
     on conflict (person_id) do update set login = excluded.login, password_hash = excluded.password_hash,
       must_change = true, failed_count = 0, locked_until = null, changed_at = now()`,
    [personId, orgId, login, hash],
  );
}

export async function peopleWithLogin(db: Queryable, personIds: string[]): Promise<Set<string>> {
  const { rows } = await db.query<{ person_id: string }>(
    `select person_id from auth.credentials where person_id = any($1::uuid[])`,
    [personIds],
  );
  return new Set(rows.map((r) => r.person_id));
}

/** Есть ли логин и до какого времени закрыт вход (после неверных паролей; прошедшее время — не закрыт). */
export async function loginStates(db: Queryable, personIds: string[]): Promise<Map<string, Date | null>> {
  const { rows } = await db.query<{ person_id: string; locked: Date | null }>(
    `select person_id, case when locked_until > now() then locked_until end as locked
     from auth.credentials where person_id = any($1::uuid[])`,
    [personIds],
  );
  return new Map(rows.map((r) => [r.person_id, r.locked]));
}
