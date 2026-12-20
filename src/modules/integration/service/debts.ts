// Приём снимка долгов за месяц расчёта.
import type { PoolClient } from 'pg';
import { openSnapshot, promoteSnapshot, upsertDebt } from '../repo/debts.ts';
import { saveStream } from '../repo/state.ts';
import { eachItem, fullMark, type BatchMeta, type BatchResult } from './batch.ts';

type Debt = { accountExternalId: string; amount: string; overdueMonths?: number | null; powerOffSince?: string | null };
export type DebtBatch = BatchMeta & { period: string; complete: boolean; items: unknown[] };

/**
 * Части снимка несут одну метку. Пока не пришла последняя часть, действует прежний снимок месяца.
 * Неполный снимок (агент упёрся в предел строк) хранится с признаком complete = false.
 * Части уже заменённого снимка принимаются, но действующим он снова не станет.
 */
export async function pushDebtSnapshot(db: PoolClient, orgId: string, batch: DebtBatch): Promise<BatchResult> {
  const key = { orgId, connector: batch.connector, period: batch.period };
  const snap = await openSnapshot(db, { ...key, mark: fullMark(batch) }, { complete: batch.complete, readAt: batch.readAt });
  const result = await eachItem<Debt>(db, batch.items, 'Debt', (d) => d.accountExternalId, (d) =>
    upsertDebt(db, snap.id, orgId, { accountExternalId: d.accountExternalId, amount: d.amount, overdueMonths: d.overdueMonths ?? null, powerOffSince: d.powerOffSince ?? null }),
  );
  if (batch.fullEnd) await promoteSnapshot(db, snap.id, key);
  await saveStream(db, { orgId, connector: batch.connector, stream: 'debts', cursor: batch.cursor ?? null, readAt: batch.readAt, full: Boolean(batch.fullEnd) });
  return result;
}
