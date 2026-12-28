// Диалоги разбираются по одному, каждый своей транзакцией: сбой в одном не лишает ответов остальных жителей.
import type pg from 'pg';
import { lostBase, withOrg, withOrgRetry } from '../../../db/pool.ts';
import { putOffWords } from '../repo/unparsed.ts';
import { AlarmFailed } from './process.ts';
import { announce, tellGiven } from './unparsed.ts';

/** Взять и разобрать следующий диалог. found получает его номер до разбора. false — разбирать больше нечего. */
export type Next = (db: pg.PoolClient, found: (dialogId: string) => void) => Promise<boolean>;

/** Не вышло — вернёмся к диалогу через несколько секунд, а после последней попытки слова жителя прочитает человек. */
export async function oneDialog(pool: pg.Pool, orgId: string, next: Next): Promise<boolean> {
  const at: { dialogId?: string } = {};
  try {
    return await withOrgRetry(pool, orgId, (db) => next(db, (id) => { at.dialogId = id; }));
  } catch (err) {
    const { dialogId } = at;
    if (!dialogId || lostBase(err)) throw err;
    process.stderr.write(`Диалог ${dialogId}: разбор не удался (${(err as { code?: string }).code ?? (err as Error).name})\n`);
    await withOrg(pool, orgId, async (db) => {
      const given = await putOffWords(db, orgId, dialogId, err instanceof AlarmFailed);
      if (given) await tellGiven(db, orgId, given);
      await announce(db, orgId);
    });
    return true;
  }
}
