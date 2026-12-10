import type { PoolClient } from 'pg';
import { fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { serviceFilter, type Principal } from '../../rights/index.ts';
import * as repo from '../repo/services.ts';

const fail = (e: unknown) => Promise.reject(fromDbError(e) ?? e);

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

export async function create(db: PoolClient, me: Principal, f: repo.ServiceFields): Promise<repo.Service> {
  const id = await repo.insertService(db, me.orgId, f).catch(fail);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'services.created', objectType: 'service', objectId: id, details: {} });
  return (await repo.getService(db, id))!;
}

export async function update(db: PoolClient, me: Principal, id: string, f: repo.ServiceFields): Promise<repo.Service> {
  if (!(await repo.getService(db, id))) throw notFound();
  await repo.updateService(db, id, f).catch(fail);
  const details = { changed: Object.keys(f), deliveryMode: f.deliveryMode ?? null };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'services.updated', objectType: 'service', objectId: id, details });
  return (await repo.getService(db, id))!;
}
