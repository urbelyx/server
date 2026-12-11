import type { PoolClient } from 'pg';
import { badRequest, conflict, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { onDutyNow } from '../../services/index.ts';
import type { Principal } from '../../rights/index.ts';
import { getWorkType } from '../../worktypes/index.ts';
import * as repo from '../repo/tasks.ts';
import { allows, ensure } from './access.ts';
import { resolveService } from './insert.ts';
import { decideDelivery, dueAt } from './rules.ts';

/**
 * Указать вид работ и службу задачи, которая ещё в очереди (обычно — тема не распознана).
 * Срок — от создания задачи по виду работ; доставка — по настройке новой службы.
 * Право tasks.assign нужно и над прежней, и над новой службой.
 */
export async function classify(
  db: PoolClient,
  me: Principal,
  id: string,
  input: { workTypeId: string; serviceId?: string },
): Promise<repo.Task> {
  const task = await repo.getTaskForUpdate(db, id);
  if (!task || !allows(me, 'tasks.view', task)) throw notFound();
  ensure(me, 'tasks.assign', task);
  if (task.status !== 'new') throw conflict('Вид работ меняется только у задачи в очереди');
  const wt = await getWorkType(db, input.workTypeId);
  if (!wt) throw badRequest('Вид работ не найден');
  const service = await resolveService(db, wt, input.serviceId);
  ensure(me, 'tasks.assign', { serviceId: service.id, assigneeId: null });
  const d = decideDelivery(service.deliveryMode, await onDutyNow(db, service.id));
  await repo.setClassification(db, id, {
    workTypeId: wt.id, serviceId: service.id, dueAt: dueAt(new Date(task.createdAt), wt.dueMinutes), ...d,
  });
  const details = { from: task.workTypeId, to: wt.id, serviceId: service.id, assigneeId: d.assigneeId };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'tasks.classify', objectType: 'task', objectId: id, details });
  return (await repo.getTask(db, id))!;
}
