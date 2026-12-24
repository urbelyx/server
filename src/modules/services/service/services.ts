import type { PoolClient } from 'pg';
import { badRequest, fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { serviceFilter, type Principal } from '../../rights/index.ts';
import * as repo from '../repo/services.ts';

const fail = (e: unknown) => Promise.reject(fromDbError(e) ?? e);

type DeliveryOff = (db: PoolClient, me: Principal, serviceId: string) => Promise<void>;
let deliveryOff: DeliveryOff | null = null;
/** Что сделать в той же транзакции, когда служба перестаёт получать заявки по дежурству. */
export function connectDeliveryOff(fn: DeliveryOff): void {
  deliveryOff = fn;
}

export async function list(db: PoolClient, me: Principal) {
  return repo.listServices(db, serviceFilter(me, 'services.view'));
}

/** Служба, видимая сотруднику по охвату services.view. Чужая — как несуществующая. */
export async function getVisible(db: PoolClient, me: Principal, id: string): Promise<repo.Service> {
  const filter = serviceFilter(me, 'services.view');
  const s = await repo.getService(db, id);
  if (!s || (filter !== null && !filter.includes(id))) throw notFound();
  return s;
}

function checkOffers(o: repo.OfferRules | undefined): void {
  if (o && o.alertMinutes <= o.widenMinutes) throw badRequest('Уведомить руководителя можно только позже, чем расширить круг исполнителей');
}

export async function create(db: PoolClient, me: Principal, f: repo.ServiceFields): Promise<repo.Service> {
  checkOffers(f.offers);
  const id = await repo.insertService(db, me.orgId, f).catch(fail);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'services.created', objectType: 'service', objectId: id, details: {} });
  return (await repo.getService(db, id))!;
}

export async function update(db: PoolClient, me: Principal, id: string, f: repo.ServiceFields): Promise<repo.Service> {
  if (!(await repo.getService(db, id))) throw notFound();
  checkOffers(f.offers);
  await repo.updateService(db, id, f).catch(fail);
  if (f.deliveryMode && f.deliveryMode !== 'on_duty') await deliveryOff?.(db, me, id);
  const details = { changed: Object.keys(f), deliveryMode: f.deliveryMode ?? null };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'services.updated', objectType: 'service', objectId: id, details });
  return (await repo.getService(db, id))!;
}
