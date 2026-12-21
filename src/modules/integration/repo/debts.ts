// Снимки долгов по месяцам: новый снимок заменяет прежний, только когда пришёл целиком.
import type { Queryable } from '../../../db/pool.ts';

export interface SnapshotKey {
  orgId: string;
  connector: string;
  period: string;
  mark: string;
}

/** Снимок для этой метки: новый — «загружается»; у повторной части обновляется признак полноты. */
export async function openSnapshot(
  db: Queryable,
  k: SnapshotKey,
  m: { complete: boolean; readAt: string },
): Promise<{ id: string; status: string }> {
  const { rows } = await db.query<{ id: string; status: string }>(
    `insert into integration.debt_snapshots as s (org_id, connector, period, mark, complete, status, read_at)
     values ($1, $2, $3, $4, $5, 'loading', $6)
     on conflict (org_id, connector, period, mark) do update set complete = excluded.complete,
       read_at = greatest(s.read_at, excluded.read_at)
     returning id, status`,
    [k.orgId, k.connector, k.period, k.mark, m.complete, m.readAt],
  );
  return rows[0]!;
}

export async function upsertDebt(
  db: Queryable,
  snapshotId: string,
  orgId: string,
  d: { accountExternalId: string; amount: string; overdueMonths: number | null; powerOffSince: string | null },
): Promise<'created' | 'updated' | 'unchanged'> {
  const { rows } = await db.query<{ created: boolean }>(
    `insert into integration.debts as d (snapshot_id, org_id, account_external_id, amount, overdue_months, power_off_since)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (snapshot_id, account_external_id) do update set amount = excluded.amount,
       overdue_months = excluded.overdue_months, power_off_since = excluded.power_off_since
     where (d.amount, d.overdue_months, d.power_off_since)
       is distinct from (excluded.amount, excluded.overdue_months, excluded.power_off_since)
     returning (xmax = 0) as created`,
    [snapshotId, orgId, d.accountExternalId, d.amount, d.overdueMonths, d.powerOffSince],
  );
  const r = rows[0];
  return !r ? 'unchanged' : r.created ? 'created' : 'updated';
}

/** Последняя часть пришла: прежний действующий снимок месяца — «заменён», этот — действующий. */
export async function promoteSnapshot(db: Queryable, id: string, k: Omit<SnapshotKey, 'mark'>): Promise<void> {
  await db.query(
    `update integration.debt_snapshots set status = 'replaced'
     where org_id = $1 and connector = $2 and period = $3 and status = 'current' and id <> $4`,
    [k.orgId, k.connector, k.period, id],
  );
  await db.query(`update integration.debt_snapshots set status = 'current' where id = $1 and status = 'loading'`, [id]);
  await markFirstSeen(db, id);
}

/** Счета, впервые попавшие в реестр должников (долг за прошлые месяцы или свет отключён): «в реестре с». */
async function markFirstSeen(db: Queryable, snapshotId: string): Promise<void> {
  await db.query(
    `insert into integration.debt_first_seen (org_id, connector, account_external_id, first_seen_at)
     select s.org_id, s.connector, d.account_external_id, s.read_at
     from integration.debts d join integration.debt_snapshots s on s.id = d.snapshot_id
     where s.id = $1 and s.status = 'current'
       and ((d.amount > 0 and coalesce(d.overdue_months, 0) >= 1) or d.power_off_since is not null)
     on conflict do nothing`,
    [snapshotId],
  );
}
