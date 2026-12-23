// Житель дописал к заявке, которая ждёт проверки связи с отключением.
import type { PoolClient } from 'pg';
import { bumpVersion } from '../repo/outage-link.ts';
import * as repo from '../repo/tasks.ts';
import { lockHousesForRecheck } from './emergency.ts';
import { rematch, waitsCheck } from './outage-move.ts';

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
