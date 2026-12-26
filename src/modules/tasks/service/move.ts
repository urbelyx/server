// Задача переходит в другую службу: одно место для передачи диспетчером, принятой просьбы и решения спора.
// Прежние предложения исполнителям отзываются, в новой службе подбор начинается заново.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import type { Service } from '../../services/index.ts';
import type { Principal } from '../../rights/index.ts';
import type { WorkType } from '../../worktypes/index.ts';
import { setFormerAssignee } from '../repo/handovers.ts';
import * as repo from '../repo/tasks.ts';
import { deliveryOf } from './deliver.ts';
import { noticeDanger } from './danger.ts';
import { restartDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { settleWait } from './wait-end.ts';

export interface Move {
  service: Service;
  workType?: WorkType | null;
  reason: string;
  /** Передача, по которой задача уходит. null — та же служба, меняется только вид работ. */
  handoverId: string | null;
  /** Слова того, кто передаёт сейчас: в них могли назвать опасность. Причину принятой просьбы уже проверили, когда просили. */
  said?: string;
}

/** Срок исполнения и подъём по аварии или просрочке прежние: передача их не останавливает и не начинает заново. */
export async function moveToService(db: PoolClient, me: Principal, task: repo.Task, m: Move): Promise<repo.Task> {
  const d = await deliveryOf(db, m.service);
  const danger = await noticeDanger(db, task, { title: m.workType?.title, said: m.said });
  await repo.setTransfer(db, task.id, {
    serviceId: m.service.id, workTypeId: m.workType?.id ?? task.workTypeId, title: m.workType?.title ?? task.title, dueAt: task.dueAt, ...d, reason: m.reason,
  });
  // За новым ответственным прежнее ожидание не тянется, даже если отдали тому же человеку в другой службе.
  await settleWait(db, task, { status: 'new' }, me.userId);
  const dispatch = d.dispatch && !danger;
  const details = {
    ...(danger ?? {}), from: task.status, to: d.status, fromServiceId: task.serviceId, serviceId: m.service.id, assigneeId: d.assigneeId,
    workTypeId: m.workType?.id ?? null, handoverId: m.handoverId, ...(dispatch ? { dispatch } : {}),
  };
  const entry = { orgId: me.orgId, actorId: me.userId, objectType: 'task', objectId: task.id };
  await record(db, { ...entry, action: 'tasks.transfer', details });
  await restartDispatch(db, me.orgId, me.userId, task.id, dispatch && !isUrgent(task));
  if (m.handoverId) {
    await setFormerAssignee(db, m.handoverId, task.assigneeId);
    if (task.assigneeId && task.assigneeId !== d.assigneeId) {
      await record(db, { ...entry, action: 'tasks.handover_worker', details: { formerId: task.assigneeId, handoverId: m.handoverId } });
    }
  }
  return (await repo.getTask(db, task.id))!;
}
