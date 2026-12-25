// Житель уточняет заявку об опасности, которая уже у диспетчера: где это, квартира, телефон. Заявка и сигнал остаются прежними.
import type { PoolClient } from 'pg';
import { canonicalHouseId } from '../../houses/index.ts';
import { record } from '../../journal/index.ts';
import { placedByStaff, setDescription, setPhone } from '../repo/source-text.ts';
import * as repo from '../repo/tasks.ts';
import { addressLine, applyEdit } from './edit.ts';
import { lockHousesForRecheck } from './emergency.ts';
import type { Who } from './handover-note.ts';
import { isOver } from './report-danger.ts';

export interface ResidentPlace {
  house?: { houseId: string; text: string };
  premise?: string;
  phone?: string;
  /** Описание с учётом уточнённого: свои строки бот знает сам. */
  describe: (now: string | null) => string | null;
}

/** kept — адрес уже указал сотрудник или работа сдана: он остаётся, а названный жителем читает человек. closed — заявку закрыли. */
export type Clarified = 'saved' | 'kept' | 'closed';

/** Адрес — со всеми последствиями, как при правке диспетчером: служба дома, авария по дому, новая служба узнаёт о сигнале. */
export async function clarifyByResident(db: PoolClient, by: Who, id: string, c: ResidentPlace): Promise<Clarified> {
  const houseId = c.house ? await canonicalHouseId(db, c.house.houseId) : null;
  // Дома занимаются раньше задачи — в том же порядке, что у нового обращения.
  await lockHousesForRecheck(db, [(await repo.getTask(db, id))?.address.houseId ?? null, houseId]);
  const task = await repo.getTaskForUpdate(db, id);
  if (!task || isOver(task)) return 'closed';
  const now = task.address;
  const named = { ...now, ...(c.house ? { houseId, text: c.house.text } : {}), ...(c.premise ? { premise: c.premise } : {}) };
  const other = addressLine(named) !== addressLine(now) || (named.houseId ?? null) !== (now.houseId ?? null);
  const kept = other && (task.status === 'done' || (await placedByStaff(db, id)));
  await applyEdit(db, by, task, kept ? now : named, c.describe(task.description));
  if (c.phone) await setPhone(db, id, c.phone);
  return kept ? 'kept' : 'saved';
}

/**
 * Строка в описание открытой заявки от самой программы. Открытая у диспетчера карточка от неё не устаревает: он как раз может
 * принимать решение по аварии.
 */
export async function addLine(db: PoolClient, orgId: string, id: string, line: string): Promise<void> {
  const task = await repo.getTaskForUpdate(db, id);
  if (!task || isOver(task) || task.description?.split('\n').includes(line)) return;
  await setDescription(db, id, [task.description, line].filter(Boolean).join('\n'));
  const details = { changes: [{ field: 'description', from: null, to: null }] };
  await record(db, { orgId, actorId: null, action: 'tasks.edit', objectType: 'task', objectId: id, details });
}
