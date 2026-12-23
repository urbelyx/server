import type { PoolClient } from 'pg';
import { getOrgSettings } from '../../settings/index.ts';
import { onDutyNow, type Service } from '../../services/index.ts';
import { decideDelivery, type Delivery } from './rules.ts';

/** Доставка по настройке службы и организации: кто дежурит, включено ли предложение исполнителям. */
export async function deliveryOf(db: PoolClient, service: Service): Promise<Delivery> {
  if (service.deliveryMode === 'on_duty' && (await getOrgSettings(db)).taskOffers) return decideDelivery('on_duty', [], true);
  return decideDelivery(service.deliveryMode, await onDutyNow(db, service.id));
}
