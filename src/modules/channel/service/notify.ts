// Сообщения жителю о ходе его заявки: взята в работу, выполнена, отменена. Без имени исполнителя и без фото.
import type { PoolClient } from 'pg';
import { taskBriefs } from '../../tasks/index.ts';
import { markNotified, openLinks } from '../repo/links.ts';
import { enqueue } from '../repo/outbox.ts';
import { statusNotice } from './replies.ts';

export async function notifyStatuses(db: PoolClient, orgId: string, limit = 200): Promise<number> {
  const links = await openLinks(db, limit);
  const briefs = new Map((await taskBriefs(db, links.map((l) => l.taskId))).map((b) => [b.id, b]));
  let sent = 0;
  for (const l of links) {
    const b = briefs.get(l.taskId);
    if (!b || b.status === l.notifiedStatus) continue;
    const notice = statusNotice(l.number, b.title, b.status);
    if (notice) {
      await enqueue(db, orgId, l.channel, l.chatId, [notice]);
      sent++;
    }
    await markNotified(db, l.taskId, b.status);
  }
  return sent;
}
