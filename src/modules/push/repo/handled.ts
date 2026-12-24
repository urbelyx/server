import type { Queryable } from '../../../db/pool.ts';

/** Какие из записей журнала уже разобраны. */
export async function handledOf(db: Queryable, journalIds: string[]): Promise<Set<string>> {
  if (journalIds.length === 0) return new Set();
  const { rows } = await db.query<{ id: string }>(
    `select journal_id as id from core.push_handled where journal_id = any($1::uuid[])`, [journalIds]);
  return new Set(rows.map((r) => r.id));
}

/** Отметить запись разобранной. false — её уже взял другой сервер. */
export async function claim(db: Queryable, orgId: string, journalId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `insert into core.push_handled (org_id, journal_id) values ($1, $2) on conflict do nothing`, [orgId, journalId]);
  return rowCount === 1;
}

/** Снять отметку: уведомление не ушло из-за сбоя связи, запись разберут ещё раз. */
export async function release(db: Queryable, journalId: string): Promise<void> {
  await db.query(`delete from core.push_handled where journal_id = $1`, [journalId]);
}

export async function setResult(db: Queryable, journalId: string, recipients: number, sent: number): Promise<void> {
  await db.query(`update core.push_handled set recipients = $2, sent = $3 where journal_id = $1`, [journalId, recipients, sent]);
}

/** Отметки старше трёх суток не нужны: журнал разбирается только за последние полчаса. */
export async function forgetOld(db: Queryable): Promise<void> {
  await db.query(`delete from core.push_handled where handled_at < now() - interval '3 days'`);
}

/** Что уже разобрано с этого времени. Запись разбирается не раньше, чем появилась, поэтому список полный. */
export async function handledSince(db: Queryable, since: string): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(`select journal_id as id from core.push_handled where handled_at >= $1`, [since]);
  return rows.map((r) => r.id);
}
