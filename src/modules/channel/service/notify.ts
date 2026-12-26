// Сообщения жителю о ходе его заявки: взята в работу, выполнена, закрыта без выезда, отменена. Без имени исполнителя и без фото.
import type { PoolClient } from 'pg';
import { linksWithNews, markNotified } from '../repo/links.ts';
import { enqueue } from '../repo/outbox.ts';
import { statusNotice } from './replies.ts';

/** Рассказать жителям новости. limit — только размер одного прохода: остальные уйдут в следующий. */
export async function notifyStatuses(db: PoolClient, orgId: string, limit = 200): Promise<number> {
  const news = await linksWithNews(db, limit);
  for (const n of news) {
    const notice = statusNotice(n.number, n.title, n.status, n.resolution, n.partner);
    if (notice) await enqueue(db, orgId, n.channel, n.chatId, [notice], n.taskId);
    await markNotified(db, n.taskId, n.resolution === 'outage' ? 'outage' : n.status);
  }
  return news.length;
}
