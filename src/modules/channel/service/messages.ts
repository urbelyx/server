// Переписка с жителем для сотрудника: посмотреть и отметить прочитанной.
import type { PoolClient } from 'pg';
import { namesOf } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import { setResidentWaiting, taskForAction, taskToView } from '../../tasks/index.ts';
import { linkOf } from '../repo/links.ts';
import { messagesOf, ratingOf } from '../repo/messages.ts';
import { photosOfTask } from '../repo/photos.ts';

export async function residentMessages(db: PoolClient, me: Principal, taskId: string) {
  const task = await taskToView(db, me, taskId);
  const link = await linkOf(db, taskId);
  if (!link) return { number: null, waiting: false, items: [], rating: null };
  const rows = await messagesOf(db, taskId);
  const photos = await photosOfTask(db, taskId);
  const names = await namesOf(db, [...new Set(rows.map((r) => r.authorId).filter((v): v is string => !!v))]);
  const rating = await ratingOf(db, taskId);
  return {
    number: link.number,
    waiting: task.residentWaiting,
    items: rows.map(({ authorId, ...r }) => ({
      ...r, createdAt: r.createdAt.toISOString(), authorName: authorId ? (names.get(authorId) ?? null) : null,
      photos: photos.filter((p) => p.messageId === r.id).map(({ id, sizeBytes, width, height }) => ({ id, sizeBytes, width, height })),
    })),
    rating: rating && { ...rating, createdAt: rating.createdAt.toISOString() },
  };
}

export async function markRead(db: PoolClient, me: Principal, taskId: string): Promise<void> {
  const task = await taskForAction(db, me, taskId, 'tasks.assign');
  await setResidentWaiting(db, task.id, false);
}
