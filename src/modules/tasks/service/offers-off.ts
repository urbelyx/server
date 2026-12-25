// Раздачу предложениями выключили — у организации или у одной службы. Предложения отзываются в той же транзакции, что и
// настройка: ни до фоновой проверки, ни после повторного включения прежнее принять нельзя. Саму заявку человеку
// передаёт фоновая проверка (switchOff). Настройки и службы о заявках не знают: их соединяет src/jobs/offers-off.ts.
import type { PoolClient } from 'pg';
import { record } from '../../journal/index.ts';
import { closeOfferGate } from '../repo/dispatch.ts';
import { withdrawAll } from '../repo/offers.ts';

export async function withdrawSwitchedOff(db: PoolClient, orgId: string, actorId: string, serviceId: string | null): Promise<void> {
  await closeOfferGate(db, orgId);
  for (const [taskId, personIds] of await withdrawAll(db, serviceId)) {
    await record(db, { orgId, actorId, action: 'tasks.offers_closed', objectType: 'task', objectId: taskId, details: { personIds, reason: 'switched_off' } });
  }
}
