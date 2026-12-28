import type { PoolClient } from 'pg';
import { badRequest, fromDbError, notFound } from '../../../http/errors.ts';
import { record } from '../../journal/index.ts';
import { unknownSpecialties } from '../../people/index.ts';
import type { Principal } from '../../rights/index.ts';
import * as repo from '../repo/worktypes.ts';

const fail = (e: unknown) => Promise.reject(fromDbError(e) ?? e);

export const list = (db: PoolClient) => repo.listWorkTypes(db);

function checkSpecialties(codes: string[] | undefined): void {
  const unknown = unknownSpecialties(codes ?? []);
  if (unknown.length) throw badRequest(`Неизвестные специальности: ${unknown.join(', ')}`);
}

export async function create(db: PoolClient, me: Principal, f: repo.WorkTypeFields): Promise<repo.WorkType> {
  checkSpecialties(f.specialties);
  const wt = await repo.insertWorkType(db, me.orgId, f).catch(fail);
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'worktypes.created', objectType: 'work_type', objectId: wt.id, details: {} });
  return wt;
}

export async function update(db: PoolClient, me: Principal, id: string, f: repo.WorkTypeFields): Promise<repo.WorkType> {
  checkSpecialties(f.specialties);
  const wt = await repo.updateWorkType(db, id, f).catch(fail);
  if (!wt) throw notFound();
  const details = { changed: Object.keys(f), dueMinutes: f.dueMinutes ?? null };
  await record(db, { orgId: me.orgId, actorId: me.userId, action: 'worktypes.updated', objectType: 'work_type', objectId: id, details });
  return wt;
}
