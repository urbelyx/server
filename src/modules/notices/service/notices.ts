import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { upsertNotice, type NoticeFromSource } from '../repo/notices.ts';

/** Оповещение по дому из обращения (плановые работы, отключения). Публикации жителям пока нет. */
export async function noticeFromSource(
  db: PoolClient,
  actorId: string | null,
  n: NoticeFromSource,
): Promise<{ noticeId: string; result: 'created' | 'updated' | 'unchanged' }> {
  const r = await upsertNotice(db, n);
  if (r.created) {
    const details = { source: n.sourceKind, houseId: n.houseId };
    await record(db, { orgId: n.orgId, actorId, action: 'notices.created', objectType: 'notice', objectId: r.id, details });
  }
  return { noticeId: r.id, result: r.created ? 'created' : r.changed ? 'updated' : 'unchanged' };
}
