import type { PoolClient } from 'pg';
import { getOrgSettings } from '../../settings/index.ts';
import { getService, onDutyNow, type Service } from '../../services/index.ts';
import * as repo from '../repo/tasks.ts';
import { restartDispatch } from './dispatch.ts';
import { isUrgent } from './dispatch-rules.ts';
import { performersOf } from './performers.ts';
import { decideDelivery, type Delivery } from './rules.ts';

/** Доставка по настройке службы и организации: кто дежурит, включено ли предложение исполнителям. С причиной «нужен человек» — в очередь, без исполнителя. */
export async function deliveryOf(db: PoolClient, service: Service, attention?: string): Promise<Delivery> {
  if (attention) return { status: 'new', assigneeId: null, needsAttention: true, attentionReason: attention, dispatch: false };
  if (service.deliveryMode === 'on_duty' && (await getOrgSettings(db)).taskOffers) return decideDelivery('on_duty', [], true);
  if (service.deliveryMode !== 'on_duty') return decideDelivery(service.deliveryMode, []);
  // Начальник тоже бывает в смене, но выполнять заявки не вправе — его пропускаем.
  const performers = await performersOf(db, service.id);
  return decideDelivery('on_duty', (await onDutyNow(db, service.id)).filter((id) => performers.has(id)));
}

/** Аварию сняли: заявка, которую никто не взял, идёт обычным порядком службы — подбором, если он включён. */
export async function resumeDispatch(db: PoolClient, orgId: string, actorId: string | null, taskId: string): Promise<void> {
  const task = await repo.getTask(db, taskId);
  if (!task || task.status !== 'new' || task.quiet || task.needsAttention || isUrgent(task)) return;
  if ((await deliveryOf(db, (await getService(db, task.serviceId))!)).dispatch) await restartDispatch(db, orgId, actorId, taskId, true);
}
