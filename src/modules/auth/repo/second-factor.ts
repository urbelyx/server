import type { Queryable } from '../../../db/pool.ts';

export interface SecondFactorRow {
  secret: string | null;
  enabledAt: Date | null;
  lastStep: number | null;
}

export async function secondFactorOf(db: Queryable, personId: string): Promise<SecondFactorRow | null> {
  const { rows } = await db.query<SecondFactorRow>(
    `select totp_secret as secret, totp_enabled_at as "enabledAt", totp_last_step::float8 as "lastStep"
     from auth.credentials where person_id = $1`,
    [personId],
  );
  return rows[0] ?? null;
}

/** Начатое подключение: новый секрет, второй шаг ещё выключен. */
export async function setPendingSecret(db: Queryable, personId: string, sealed: string): Promise<void> {
  await db.query(
    `update auth.credentials set totp_secret = $2, totp_enabled_at = null, totp_last_step = null where person_id = $1`,
    [personId, sealed],
  );
}

export async function enable(db: Queryable, personId: string, step: number): Promise<void> {
  await db.query(`update auth.credentials set totp_enabled_at = now(), totp_last_step = $2 where person_id = $1`, [personId, step]);
}

export async function markUsed(db: Queryable, personId: string, step: number): Promise<void> {
  await db.query(`update auth.credentials set totp_last_step = $2 where person_id = $1`, [personId, step]);
}

/** Сброс: секрет стирается. false — у человека нет логина. */
export async function clear(db: Queryable, personId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `update auth.credentials set totp_secret = null, totp_enabled_at = null, totp_last_step = null where person_id = $1`,
    [personId],
  );
  return (rowCount ?? 0) > 0;
}
