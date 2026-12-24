import type { PoolClient } from 'pg';
import { badRequest, conflict } from '../../../http/errors.ts';
import { getService } from '../../services/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import type { Task } from '../repo/tasks.ts';
import { lockVisible } from './actions.ts';
import { ensure, ensureDirect } from './access.ts';
import { ensureMovable, recordDirect } from './handover.ts';
import { refuseArea } from './insert.ts';
import { moveToService } from './move.ts';
import { checkTriage } from './triage.ts';

export interface TransferInput {
  serviceId: string;
  workTypeId?: string;
  reason: string;
  expectedVersion?: number;
}

/**
 * Передать открытую задачу сразу (другой ЖЭУ, Аварийная, Электрослужба) — диспетчер. Начальник просит службу
 * о передаче (handover.ts). Исполнитель снимается, доставка — по порядку новой службы, срок прежний.
 */
export async function transfer(db: PoolClient, me: Principal, id: string, input: TransferInput): Promise<Task> {
  const task = await lockVisible(db, me, id, input.expectedVersion);
  ensure(me, 'tasks.assign', task);
  ensureMovable(task);
  checkTriage(me, task);
  const service = await getService(db, input.serviceId);
  if (!service) throw badRequest('Служба не найдена');
  ensureDirect(me, task.serviceId, service.id);
  const wt = input.workTypeId ? await getWorkType(db, input.workTypeId) : null;
  if (input.workTypeId && !wt) throw badRequest('Вид работ не найден');
  const same = service.id === task.serviceId;
  if (same && !wt) throw conflict('Задача уже в этой службе', 'same_service');
  await refuseArea(db, service, task.address.houseId, wt?.id ?? task.workTypeId);
  const handoverId = same ? null : await recordDirect(db, me, task, service.id, input.reason);
  return moveToService(db, me, task, { service, workType: wt, reason: input.reason, handoverId, said: input.reason });
}
