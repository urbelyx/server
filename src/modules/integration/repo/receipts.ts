// Снимки квитанций по месяцам: новый снимок заменяет прежний, только когда пришёл целиком (как долги).
import type { Queryable } from '../../../db/pool.ts';
import type { SnapshotKey } from './debts.ts';

export async function openReceiptSnapshot(
  db: Queryable,
  k: SnapshotKey,
  m: { complete: boolean; readAt: string },
): Promise<{ id: string; status: string }> {
  const { rows } = await db.query<{ id: string; status: string }>(
    `insert into integration.receipt_snapshots as s (org_id, connector, period, mark, complete, status, read_at)
     values ($1, $2, $3, $4, $5, 'loading', $6)
     on conflict (org_id, connector, period, mark) do update set complete = excluded.complete,
       read_at = greatest(s.read_at, excluded.read_at)
     returning id, status`,
    [k.orgId, k.connector, k.period, k.mark, m.complete, m.readAt],
  );
  return rows[0]!;
}

export interface ReceiptRow {
  accountExternalId: string;
  openingBalance: string | null;
  charged: string | null;
  paid: string | null;
  toPay: string;
  closingBalance: string | null;
}

export async function upsertReceipt(
  db: Queryable,
  snapshotId: string,
  orgId: string,
  r: ReceiptRow,
): Promise<'created' | 'updated' | 'unchanged'> {
  const { rows } = await db.query<{ created: boolean }>(
    `insert into integration.receipts as r (snapshot_id, org_id, account_external_id, opening_balance, charged, paid,
       to_pay, closing_balance)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (snapshot_id, account_external_id) do update set opening_balance = excluded.opening_balance,
       charged = excluded.charged, paid = excluded.paid, to_pay = excluded.to_pay, closing_balance = excluded.closing_balance
     where (r.opening_balance, r.charged, r.paid, r.to_pay, r.closing_balance)
       is distinct from (excluded.opening_balance, excluded.charged, excluded.paid, excluded.to_pay, excluded.closing_balance)
     returning (xmax = 0) as created`,
    [snapshotId, orgId, r.accountExternalId, r.openingBalance, r.charged, r.paid, r.toPay, r.closingBalance],
  );
  const x = rows[0];
  return !x ? 'unchanged' : x.created ? 'created' : 'updated';
}

/** Последняя часть пришла: прежний действующий снимок месяца — «заменён», этот — действующий. */
export async function promoteReceiptSnapshot(db: Queryable, id: string, k: Omit<SnapshotKey, 'mark'>): Promise<void> {
  await db.query(
    `update integration.receipt_snapshots set status = 'replaced'
     where org_id = $1 and connector = $2 and period = $3 and status = 'current' and id <> $4`,
    [k.orgId, k.connector, k.period, id],
  );
  await db.query(`update integration.receipt_snapshots set status = 'current' where id = $1 and status = 'loading'`, [id]);
}
