// Диалоги разбираются по одному, каждый своей транзакцией: сбой в одном не лишает ответов остальных жителей.
import type pg from 'pg';
import { withOrg, withOrgRetry } from '../../../db/pool.ts';
import { postponeDialog } from '../repo/dialogs.ts';

const AGAIN_MS = 60_000;

/** Взять и разобрать следующий диалог. found получает его номер до разбора. false — разбирать больше нечего. */
export type Next = (db: pg.PoolClient, found: (dialogId: string) => void) => Promise<boolean>;

/** Не вышло — к диалогу вернёмся через минуту, слова жителя никуда не денутся. */
export async function oneDialog(pool: pg.Pool, orgId: string, next: Next): Promise<boolean> {
  const at: { dialogId?: string } = {};
  try {
    return await withOrgRetry(pool, orgId, (db) => next(db, (id) => { at.dialogId = id; }));
  } catch (err) {
    const { dialogId } = at;
    if (!dialogId) throw err;
    process.stderr.write(`Диалог ${dialogId}: разбор не удался (${(err as { code?: string }).code ?? (err as Error).name}), повтор через минуту\n`);
    await withOrg(pool, orgId, (db) => postponeDialog(db, dialogId, AGAIN_MS));
    return true;
  }
}
