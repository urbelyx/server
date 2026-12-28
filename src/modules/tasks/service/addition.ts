// Житель дописал к заявке, которая ждёт проверки связи с отключением.
import type { PoolClient } from 'pg';
import { notesOf } from '../repo/notes.ts';
import { bumpVersion } from '../repo/outage-link.ts';
import * as repo from '../repo/tasks.ts';
import { record } from '../../journal/index.ts';
import { noticeDanger } from './danger.ts';
import { lockHousesForRecheck } from './emergency.ts';
import { keepWhole, withLine } from './long-text.ts';
import { rematch, waitsCheck } from './outage-move.ts';
import { isOver } from './report-danger.ts';

/** Занять заявку до записи сообщения: дом раньше заявки, как у нового обращения. Закрыть её в это время никто не сможет. */
export async function lockForResident(db: PoolClient, taskId: string): Promise<void> {
  await lockHousesForRecheck(db, [(await repo.getTask(db, taskId))?.address.houseId ?? null]);
  await repo.getTaskForUpdate(db, taskId);
}

/**
 * Дописанное уже в журнале: связь проверяется заново. Своя неисправность или другой ресурс её снимают, и заявка идёт обычным
 * ходом; непонятное оставляет заявку диспетчеру, но связать её теперь можно только с причиной. Заявка занята вызывающим.
 */
export async function recheckAddition(db: PoolClient, actorId: string | null, taskId: string): Promise<void> {
  const task = await repo.getTaskForUpdate(db, taskId);
  if (!task || !waitsCheck(task)) return;
  await rematch(db, { orgId: task.orgId, userId: actorId }, task, task.address, task.description);
  await bumpVersion(db, taskId);
}

const CHAT_DANGER = 'В домовом чате пишут об опасности';

/**
 * По теме домового чата уже есть заявка, а соседи пишут об опасности: это слова о ней же. Самих сообщений в заявке нет,
 * поэтому в описание добавляется строка с сутью без имён и цитат. reported — опасность отметил помощник, а какая, не сказано.
 */
export async function dangerInChat(
  db: PoolClient, by: { orgId: string; actorId: string | null }, taskId: string, c: { said: string; reported: boolean; about: string },
): Promise<void> {
  await lockForResident(db, taskId);
  const task = await repo.getTaskForUpdate(db, taskId);
  if (!task || isOver(task)) return;
  const danger = await noticeDanger(db, task, { said: c.said, reported: c.reported, source: 'resident' });
  if (!danger) return;
  // Строка одна, сколько бы соседей ни написало: время каждого упоминания хранит журнал.
  const told = task.description?.includes(CHAT_DANGER) || (await notesOf(db, task.id)).some((n) => n.authorId === null && n.text.startsWith(CHAT_DANGER));
  if (!told) {
    const { description, rest } = withLine(task.description, `${CHAT_DANGER}: ${c.about}.`);
    await repo.setTextFields(db, task.id, task.address, description);
    if (rest) await keepWhole(db, task, CHAT_DANGER, `${c.about}.`);
  }
  const details = { ...(told ? {} : { changes: [{ field: 'description', from: null, to: null }] }), ...danger };
  await record(db, { ...by, action: 'tasks.edit', objectType: 'task', objectId: task.id, details });
}
