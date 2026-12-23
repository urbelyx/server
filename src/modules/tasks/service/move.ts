// Задача переходит в другую службу: одно место для передачи диспетчером, принятой просьбы и решения спора.
// Сюда же подключается подбор исполнителя: прежние предложения снять, в новой службе начать заново.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { onDutyNow, type Service } from '../../services/index.ts';
import type { Principal } from '../../rights/index.ts';
import type { WorkType } from '../../worktypes/index.ts';
import { setFormerAssignee } from '../repo/handovers.ts';
import * as repo from '../repo/tasks.ts';
import { decideDelivery } from './rules.ts';

export interface Move {
  service: Service;
  workType?: WorkType | null;
  reason: string;
  /** Передача, по которой задача уходит. null — та же служба, меняется только вид работ. */
  handoverId: string | null;
}

/** Срок исполнения и подъём по аварии или просрочке прежние: передача их не останавливает и не начинает заново. */
export async function moveToService(db: PoolClient, me: Principal, task: repo.Task, m: Move): Promise<repo.Task> {
  const d = decideDelivery(m.service.deliveryMode, await onDutyNow(db, m.service.id));
  await repo.setTransfer(db, task.id, {
    serviceId: m.service.id, workTypeId: m.workType?.id ?? task.workTypeId, title: m.workType?.title ?? task.title, dueAt: task.dueAt, ...d, reason: m.reason,
  });
  const details = {
    from: task.status, to: d.status, fromServiceId: task.serviceId, serviceId: m.service.id, assigneeId: d.assigneeId,
    workTypeId: m.workType?.id ?? null, handoverId: m.handoverId,
  };
  const entry = { orgId: me.orgId, actorId: me.userId, objectType: 'task', objectId: task.id };
  await record(db, { ...entry, action: 'tasks.transfer', details });
  if (m.handoverId) {
    await setFormerAssignee(db, m.handoverId, task.assigneeId);
    if (task.assigneeId && task.assigneeId !== d.assigneeId) {
      await record(db, { ...entry, action: 'tasks.handover_worker', details: { formerId: task.assigneeId, handoverId: m.handoverId } });
    }
  }
  return (await repo.getTask(db, task.id))!;
}
